#requires -Version 5.1
# irm https://yopo.milly.me/install.ps1 | iex
# Also runs from disk. -VerifyOnly checks the signed release without installing.
& {
param(
    [ValidateSet('install', 'update', 'uninstall')][string]$Action = 'install',
    [switch]$NoOpen,
    [switch]$VerifyOnly,
    [int]$CallerPid = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Run Yopo setup in 64-bit PowerShell on Windows x64.'
}
$site = 'https://yopo.milly.me'
$modulus = 'ze00WKdUMvSEOorudA7ATGdPAaeBEYWOLKxfw1nxEnDgZaGcE23Opuv1RjuZlA4UQEpAlQDTsJzoDVB0KTDKI9sXeCu+hT/ytq/xWFQlOOte9BEiIlluwu79fHbjhH9nDqrECfrO/0dO7Ar2ZAoxVfFn5KPAhLFjIORdySdod78KeOxygS0Uganf0dVwBUvW5+qfZ+JRSLqpL2gA/2+0Ew5dOOLcfqb4MW1i7J7HEvue0j/Hajre0GETvKIFkSuKQmHatvF3VcrB7O+FrTkZlsPpdIHYvJYzgQ2FE6fxlhUajUlKwlkdZFf9BxKTx8UcMmjbxZi/fiEO5Awm62fIQIABzRBTQ0g3dceraj04tCeFTMLGIADICHuvfGfJLZcx8QnhCCp7ZnvYijBJZhiloH41Q1z+p+sgwAioWuwwOZ8iRX8zssip867UKstQkgpZC14jlwHIslF4fb73kgzL8y87sziHlFP5uCijQCnSLbIztTSmcr7cq24YnKz2pfAJ'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$local = [Environment]::GetFolderPath('LocalApplicationData')
$userHive = [Microsoft.Win32.Registry]::CurrentUser
$defaultDir = Join-Path $local 'Programs\Yopo'
$browsers = 'Chrome', 'Edge', 'Firefox'
$schema = 'yopo-windows-v1'

function Get-YopoHash([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Read-YopoRelease([byte[]]$Bytes) {
    $ascii = [Text.Encoding]::ASCII
    $text = $ascii.GetString($Bytes)
    if ($text -cmatch '[^ -~\n]' -or $text -cnotmatch '\A([A-Za-z0-9+/]{512})\n' -or
        -not $text.EndsWith([string][char]10)) { throw 'Invalid Yopo release manifest.' }
    $signature = [Convert]::FromBase64String($Matches[1])
    $body = $text.Substring(513)
    $key = [Security.Cryptography.RSAParameters]::new()
    $key.Modulus = [Convert]::FromBase64String($modulus)
    $key.Exponent = [Convert]::FromBase64String('AQAB')
    $rsa = [Security.Cryptography.RSA]::Create()
    try {
        $rsa.ImportParameters($key)
        if (-not $rsa.VerifyData($ascii.GetBytes($body), $signature,
            [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)) {
            throw 'Invalid Yopo release signature.'
        }
    } finally { $rsa.Dispose() }
    $lines = $body.Substring(0, $body.Length - 1).Split([char]10)
    if ($lines.Count -ne 10 -or $lines[0] -cne 'yopo-install-v1' -or
        $lines[1] -cnotmatch '^version [0-9]+\.[0-9]+\.[0-9]+$' -or
        $lines[2] -cnotmatch '^build [a-f0-9]{40}$' -or
        $lines[3] -cnotmatch '^sequence [0-9]{10}$' -or
        $lines[4] -cnotmatch '^source (pages|github)$') { throw 'Unexpected release header.' }
    $version = $lines[1].Substring(8)
    $build = $lines[2].Substring(6)
    $name = 'Yopo-Windows-x64-Store.zip'
    $targets = @{}
    foreach ($line in $lines[5..9]) {
        if ($line -cnotmatch '^(windows-x64|linux-x64|linux-arm64|macos-x64|macos-arm64) ([a-f0-9]{64}) ([a-zA-Z0-9._-]+)$' -or
            $targets.ContainsKey($Matches[1])) { throw 'Unexpected or duplicate release target.' }
        $targets[$Matches[1]] = @{ Hash = $Matches[2]; Name = $Matches[3] }
    }
    $asset = $targets['windows-x64']
    if ($asset.Name -cne $name) { throw 'Missing Windows store companion.' }
    $url = if ($lines[4] -ceq 'source pages') { "$site/downloads/desktop/$build/$name" }
    else { "https://github.com/millylee/yopo/releases/download/v$version/$name" }
    @{ Version = $version; Build = $build; Sequence = [long]$lines[3].Substring(9); Hash = $asset.Hash; Url = $url }
}

function Get-YopoPackage {
    $client = [Net.WebClient]::new()
    $security = [Net.ServicePointManager]::SecurityProtocol
    try {
        [Net.ServicePointManager]::SecurityProtocol = $security -bor [Net.SecurityProtocolType]::Tls12
        $release = Read-YopoRelease ($client.DownloadData("$site/install/manifest-v1.txt"))
        Write-Host "Downloading Yopo $($release.Version) for Windows x64..."
        $zipBytes = $client.DownloadData($release.Url)
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $security
        $client.Dispose()
    }
    if ((Get-YopoHash $zipBytes) -cne $release.Hash) { throw 'Yopo package SHA-256 mismatch.' }
    Add-Type -AssemblyName System.IO.Compression
    $zip = [IO.Compression.ZipArchive]::new([IO.MemoryStream]::new($zipBytes))
    try {
        # Only read fixed members. Never extract archive paths to disk.
        $prefix = "Yopo-$($release.Version)-Windows-x64-Store"
        foreach ($name in 'yopo.exe', 'install.ps1', 'windows-manage.ps1', 'scripts/register-host.ps1') {
            $entries = @($zip.Entries | Where-Object { $_.FullName -ceq "$prefix/$name" })
            if ($entries.Count -ne 1 -or $entries[0].Length -le 0 -or $entries[0].Length -gt 128MB) {
                throw "Invalid package member: $name"
            }
            $stream = $entries[0].Open()
            $buffer = [IO.MemoryStream]::new()
            try {
                $stream.CopyTo($buffer)
                $release[[IO.Path]::GetFileName($name)] = $buffer.ToArray()
            } finally { $stream.Dispose(); $buffer.Dispose() }
        }
    } finally { $zip.Dispose() }
    $release
}

function Assert-YopoPath([string]$File) {
    if ($File -notmatch '^[a-z]:\\' -or [IO.Path]::GetFullPath($File) -ine $File) {
        throw "Not a local absolute path: $File"
    }
    while ($File) {
        if ((Test-Path -LiteralPath $File) -and
            ((Get-Item -Force -LiteralPath $File).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing to modify a link or junction: $File"
        }
        $File = [IO.Path]::GetDirectoryName($File)
    }
}

function Read-YopoReceipt([string]$Root) {
    $state = Join-Path $Root '.yopo-install'
    if (-not (Test-Path -LiteralPath $state)) { return }
    $file = Join-Path $state 'receipt.json'
    Assert-YopoPath $file
    $r = [IO.File]::ReadAllText($file, $utf8) | ConvertFrom-Json
    $target = Join-Path $Root 'yopo.exe'
    if ($r.schema -cne $schema -or $r.exe -ine $target -or $r.sequence -notmatch '^[0-9]{10}$' -or
        $r.pathAdded -isnot [bool] -or $r.stores -isnot [array] -or
        @($r.stores | Where-Object { $_ -cnotin $browsers }).Count) { throw "Invalid install receipt: $file" }
    $files = @{
        $target = $r.exeSha256
        (Join-Path $state 'install.ps1') = $r.installerSha256
        (Join-Path $state 'windows-manage.ps1') = $r.managerSha256
        (Join-Path $state 'register-host.ps1') = $r.registrarSha256
    }
    if ($r.previousSha256) { $files[(Join-Path $state 'previous.exe')] = $r.previousSha256 }
    foreach ($path in $files.Keys) {
        Assert-YopoPath $path
        if ((Get-YopoHash ([IO.File]::ReadAllBytes($path))) -cne $files[$path]) {
            throw "Installed file changed. Refusing to replace or remove it: $path"
        }
    }
    $r
}

$removing = $Action -eq 'uninstall'
$rootHint = $defaultDir
if ($PSScriptRoot -and [IO.Path]::GetFileName($PSScriptRoot) -ieq '.yopo-install') {
    $rootHint = [IO.Path]::GetDirectoryName($PSScriptRoot)
}
if ($VerifyOnly -or -not $removing) {
    $package = Get-YopoPackage
    if ($VerifyOnly) {
        Write-Output "Verified Yopo $($package.Version) build $($package.Build) sequence $($package.Sequence) SHA-256 $($package.Hash)"
        return
    }
    $manager = $utf8.GetString($package['windows-manage.ps1'])
} else {
    # The local CLI supplies the script at its own location. No network on uninstall.
    if (-not (Read-YopoReceipt $rootHint)) { throw 'No Yopo install receipt. Manual files were left untouched.' }
    $manager = [IO.File]::ReadAllText((Join-Path $rootHint '.yopo-install\windows-manage.ps1'), $utf8)
}
& ([scriptblock]::Create($manager))
} @args
