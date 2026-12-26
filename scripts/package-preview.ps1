#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$Compiler = $env:YOPO_ISCC,
    [string]$TargetDir = 'target/preview',
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    if (-not $Compiler) {
        $iscc = Get-Command ISCC.exe -ErrorAction SilentlyContinue
        if ($iscc) { $Compiler = $iscc.Source }
        else {
            $Compiler = @(
                (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
                (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
            ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
        }
    }
    if (-not $Compiler) { throw 'Set YOPO_ISCC or supply -Compiler with the path to Inno Setup 6 ISCC.exe.' }
    $Compiler = (Resolve-Path -LiteralPath $Compiler).Path
    if (-not $SkipBuild) {
        pnpm build:web
        if ($LASTEXITCODE) { throw 'Web build failed.' }
        # Preview builds must not stage a different ID in apps/extension.
        pnpm --filter @yopo/extension build:all
        if ($LASTEXITCODE) { throw 'Extension build failed.' }
        cargo build --locked --release --target-dir $TargetDir
        if ($LASTEXITCODE) { throw 'Daemon build failed.' }
    }
    $exe = (Resolve-Path -LiteralPath (Join-Path $TargetDir 'release\yopo.exe')).Path
    node scripts/verify-embedded.mjs $exe
    if ($LASTEXITCODE) { throw 'Rebuild the daemon with current web assets and icons.' }
    $build = (New-Item -ItemType Directory -Path (Join-Path $root "work\setup-$([guid]::NewGuid().ToString('N'))") -Force).FullName
    $source = Join-Path $build 'source'
    $metadata = node scripts/stage-preview.mjs $exe $source
    if ($LASTEXITCODE) { throw 'Preview staging failed.' }
    $preview = $metadata | ConvertFrom-Json
    $env:TEMP = (New-Item -ItemType Directory -Path (Join-Path $build 'temp')).FullName
    $env:TMP = $env:TEMP
    $iss = Join-Path $root 'packaging\windows\yopo.iss'
    $log = Join-Path $build 'compiler.log'
    # A transient Windows file lock during the icon update can cause error 110.
    # Never retry syntax errors or copy the output of a failed compilation.
    for ($attempt = 1; $attempt -le 4; $attempt++) {
        & $Compiler /Q "/DSourceRoot=$source" "/DProductVersion=$($preview.version)" "/DExtensionId=$($preview.extensionId)" "/O$build" $iss *> $log
        if ($LASTEXITCODE -eq 0) { break }
        if ($attempt -eq 4 -or -not (Select-String -LiteralPath $log -Pattern 'EndUpdateResource failed.*\(110\)')) {
            Get-Content -LiteralPath $log -Tail 10 | Write-Host
            throw "Inno Setup compilation failed. Inspect $log."
        }
        Start-Sleep -Seconds 2
    }
    $name = "Yopo-Setup-$($preview.version)-windows-x64.exe"
    $dist = (New-Item -ItemType Directory -Path (Join-Path $root 'dist') -Force).FullName
    $dest = Join-Path $dist $name
    Copy-Item -LiteralPath (Join-Path $build $name) -Destination $dest -Force
    Write-Output "Unpublished preview for $($preview.extensionId) staged in $source"
    Get-FileHash -LiteralPath $dest -Algorithm SHA256
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
    Pop-Location
}
