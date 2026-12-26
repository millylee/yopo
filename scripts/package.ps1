#requires -Version 5.1
[CmdletBinding()]
param([switch]$SkipBuild, [string]$TargetDir = 'target')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    if (-not $SkipBuild) {
        pnpm build:all
        if ($LASTEXITCODE -ne 0) { throw 'Web or extension build failed.' }
        cargo build --locked --release --target-dir $TargetDir
        if ($LASTEXITCODE -ne 0) { throw 'Cargo build failed.' }
    }
    node scripts/verify-builds.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Missing or invalid extension build. Run pnpm build:all first.' }
    $exe = Join-Path $TargetDir 'release/yopo.exe'
    node scripts/verify-embedded.mjs $exe
    if ($LASTEXITCODE -ne 0) { throw 'The executable is missing or embeds stale web assets.' }
    $manifest = Get-Content -Raw -Encoding UTF8 apps/extension/.output/chrome-mv3/manifest.json | ConvertFrom-Json
    $folder = "yopo-$($manifest.version)-windows-x64"
    $dist = New-Item -Path (Join-Path $root 'dist') -ItemType Directory -Force
    $destination = Join-Path $dist.FullName "$folder.zip"
    $stage = Join-Path $dist.FullName "$folder-$([guid]::NewGuid().ToString('N')).tmp"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($stage,[IO.Compression.ZipArchiveMode]::Create)
    try {
        $items = @($exe, 'docs/operations.md', 'scripts/register-host.ps1', 'scripts/set-newtab.ps1')
        # Keep the previous unpacked Chrome location. Never package the source
        # directory: it also holds pnpm links, tests, and development artifacts.
        foreach ($target in 'chrome-mv3','firefox-mv3','firefox-mv2','chrome-mv2') {
            $out = (Resolve-Path -LiteralPath "apps/extension/.output/$target").Path
            $layout = if ($target -eq 'chrome-mv3') { 'extension' } else { $target }
            foreach ($file in Get-ChildItem -LiteralPath $out -Recurse -File) {
                $name = $file.FullName.Substring($out.Length + 1).Replace('\','/')
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, "$folder/apps/$layout/$name")
            }
        }
        foreach ($item in $items) {
            $entry = switch ($item) {
                $exe { 'yopo.exe' }
                'docs/operations.md' { 'README.md' }
                default { $item }
            }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Resolve-Path -LiteralPath $item).Path, "$folder/$entry")
        }
    } finally {
        $archive.Dispose()
    }
    Move-Item -LiteralPath $stage -Destination $destination -Force
    Get-FileHash -LiteralPath $destination -Algorithm SHA256
} finally {
    Pop-Location
}
