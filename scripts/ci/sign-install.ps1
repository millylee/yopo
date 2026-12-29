#requires -Version 7.4
# Offline, maintainer-only signing. This script neither publishes nor exports the signing key.
[CmdletBinding(DefaultParameterSetName='Sign')]
param(
    [Parameter(Mandatory,ParameterSetName='Init')][switch]$Initialize,
    [Parameter(Mandatory,ParameterSetName='Sign')][string]$PackageDir,
    [Parameter(Mandatory,ParameterSetName='Sign')][string]$OutputDir,
    [Parameter(Mandatory,ParameterSetName='Sign')][ValidateSet('pages','github')][string]$Source,
    [Parameter(ParameterSetName='Sign')][string]$PreviousManifest
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if (!$IsWindows) { throw 'Use the Windows account that owns the installer signing key.' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$keyDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'YopoRelease'
$private = Join-Path $keyDir 'install-v1.dpapi'
$public = Join-Path $root 'packaging/install-public.pem'
$user = [Security.Cryptography.DataProtectionScope]::CurrentUser
$rsa = [Security.Cryptography.RSA]::Create(3072)
$hashName = [Security.Cryptography.HashAlgorithmName]::SHA256
$padding = [Security.Cryptography.RSASignaturePadding]::Pkcs1
$ascii = [Text.Encoding]::ASCII
function Assert-YopoManifestSignature([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $text = $ascii.GetString($bytes)
    if ($text.IndexOf("`n") -ne 512) { throw 'Invalid signature line.' }
    $signature = [Convert]::FromBase64String($text.Substring(0,512))
    if (!$rsa.VerifyData([byte[]]$bytes[513..($bytes.Length-1)], $signature, $hashName, $padding)) {
        throw 'Invalid signature.'
    }
    if ($text -cnotmatch '(?m)^sequence ([0-9]{10})$') { throw 'Missing sequence.' }
    return [long]$Matches[1]
}
try {
    if ($Initialize) {
        if ((Test-Path -LiteralPath $private) -or (Test-Path -LiteralPath $public)) {
            throw 'Refusing to replace an existing installer key.'
        }
        [IO.Directory]::CreateDirectory($keyDir) | Out-Null
        $raw = $rsa.ExportPkcs8PrivateKey()
        try { $wrapped = [Security.Cryptography.ProtectedData]::Protect($raw, $null, $user) }
        finally { [Array]::Clear($raw) }
        $stream = [IO.File]::Open($private,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
        try { $stream.Write($wrapped) } finally { $stream.Dispose() }
        [IO.File]::WriteAllText($public, ($rsa.ExportSubjectPublicKeyInfoPem().Replace("`r",'') + "`n"), $ascii)
        Write-Output "Public key: $public. Keep $private with the signing account."
        return
    }
    $raw = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($private), $null, $user)
    try { $rsa.ImportPkcs8PrivateKey($raw, [ref]$null) } finally { [Array]::Clear($raw) }
    if ($rsa.KeySize -ne 3072 -or $rsa.ExportSubjectPublicKeyInfoPem().Replace("`r",'') -cne [IO.File]::ReadAllText($public).Trim().Replace("`r",'')) {
        throw 'Local key does not match the committed public key.'
    }
    $packages = (Resolve-Path -LiteralPath $PackageDir).Path
    $report = Get-Content -LiteralPath (Join-Path $packages 'report.json') -Raw -Encoding utf8 | ConvertFrom-Json
    $build = $report.commit
    $version = $report.version
    if ($build -cnotmatch '^[a-f0-9]{40}$' -or $version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or
        (git -C $root rev-parse HEAD) -cne $build) { throw 'Check out the exact commit being signed.' }
    if (($Source -eq 'github' -and $report.tag -cne "v$version") -or ($Source -eq 'pages' -and $report.tag)) {
        throw 'Stable tags must use github. Untagged desktop builds must use pages.'
    }
    $sequence = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ($PreviousManifest -and $sequence -le (Assert-YopoManifestSignature (Resolve-Path -LiteralPath $PreviousManifest).Path)) {
        throw 'The current channel sequence must increase.'
    }
    $lines = @('yopo-install-v1', "version $version", "build $build", "sequence $sequence", "source $Source")
    foreach ($target in 'windows-x64','linux-x64','linux-arm64','macos-x64','macos-arm64') {
        $name = if ($target -eq 'windows-x64') { 'Yopo-Windows-x64-Store.zip' } else { "yopo-$version-$target.tar.gz" }
        $file = Get-Item -LiteralPath (Join-Path $packages $name)
        $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash.ToLowerInvariant()
        if ($file.LinkType -or $file.Length -le 0 -or $file.Length -ne $report.files.$name.bytes -or
            $sha -cne $report.files.$name.sha256) { throw "Unexpected or corrupt file: $name" }
        $lines += "$target $sha $name"
    }
    $data = $ascii.GetBytes(($lines -join "`n") + "`n")
    $sig = [Convert]::ToBase64String($rsa.SignData($data, $hashName, $padding))
    $output = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDir, (Get-Location).Path)).FullName
    $path = Join-Path $output 'manifest-v1.txt'
    $stream = [IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try { $stream.Write($ascii.GetBytes("$sig`n")); $stream.Write($data) } finally { $stream.Dispose() }
    if ((Assert-YopoManifestSignature $path) -ne $sequence) { throw 'Signature verification failed.' }
    Write-Output "Verified $path for $build"
} finally {
    $rsa.Dispose()
}
