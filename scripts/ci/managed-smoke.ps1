#requires -Version 7.4
# Real installed CLI and HKCU, on the same disposable VM as the preview smoke.
# Replace only the download transport and signing key in a private test copy.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    (Resolve-Path .).Path -ine $env:GITHUB_WORKSPACE) { throw 'Requires a disposable Windows runner.' }
$app = Join-Path $env:LOCALAPPDATA 'Programs\Yopo'
$exe = Join-Path $app 'yopo.exe'
$receipt = Join-Path $app '.yopo-install\receipt.json'
$env:YOPO_PORT = '0'
$env:YOPO_TRAY = '0'
$env:YOPO_TEST_CHANNEL = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString('N'))
$env:YOPO_DATA_DIR = Join-Path $env:YOPO_TEST_CHANNEL 'data'
if ((Test-Path $app) -or (Get-Process yopo -ErrorAction SilentlyContinue)) { throw 'Unexpected installation' }
foreach ($vendor in 'Google\Chrome','Microsoft\Edge','Mozilla') {
    if (Test-Path "HKCU:\Software\$vendor\NativeMessagingHosts\app.yopo.native") { throw 'Unexpected registration' }
}
$dir = New-Item -ItemType Directory -Path $env:YOPO_TEST_CHANNEL
$package = Join-Path $dir.FullName 'desktop.zip'
$rsa = [Security.Cryptography.RSA]::Create(3072)
try {
    $version = (Get-Content apps/extension/package.json -Raw | ConvertFrom-Json).version
    $leaf = "Yopo-$version-Windows-x64-Store"
    Expand-Archive -Path dist/ci/Yopo-Windows-x64-Store.zip -DestinationPath $dir.FullName
    $bootstrap = Join-Path $dir.FullName "$leaf\install.ps1"
    $modulus = [Convert]::ToBase64String($rsa.ExportParameters($false).Modulus)
    $source = [IO.File]::ReadAllText($bootstrap) -creplace "(?m)^\x24modulus = '[A-Za-z0-9+/]{512}'", ('$$modulus' + " = '$modulus'")
    $source = $source.Replace('$client.DownloadData("$site/install/manifest-v1.txt")', '[IO.File]::ReadAllBytes("$env:YOPO_TEST_CHANNEL\manifest")')
    $source = $source.Replace('$client.DownloadData($release.Url)', '[IO.File]::ReadAllBytes("$env:YOPO_TEST_CHANNEL\desktop.zip")')
    if (!$source.Contains($modulus) -or $source.Contains('DownloadData(')) { throw 'Unexpected bootstrap format' }
    [IO.File]::WriteAllText($bootstrap, $source)
    function New-YopoTestRelease([int]$Sequence) {
        [IO.File]::WriteAllText((Join-Path $dir.FullName "$leaf\README.txt"), "Fixture $Sequence")
        Compress-Archive -Path (Join-Path $dir.FullName $leaf) -DestinationPath $package -Force
        $sha = (Get-FileHash $package).Hash.ToLowerInvariant()
        $lines = @('yopo-install-v1', "version $version", "build $env:GITHUB_SHA", "sequence $Sequence", 'source pages',
                   "windows-x64 $sha Yopo-Windows-x64-Store.zip")
        foreach ($name in 'linux-x64','linux-arm64','macos-x64','macos-arm64') {
            $lines += "$name $sha yopo-$version-$name.tar.gz"
        }
        $body = ($lines -join "`n") + "`n"
        $signature = $rsa.SignData([Text.Encoding]::ASCII.GetBytes($body),
            [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        [IO.File]::WriteAllText((Join-Path $dir.FullName 'manifest'), [Convert]::ToBase64String($signature) + "`n" + $body)
    }
    New-YopoTestRelease 1800000000
    & $bootstrap -NoOpen
    if (!(Test-Path $exe)) { throw 'No CLI installed' }
    $report = & $exe doctor | ConvertFrom-Json
    if (!$report.managed -or !$report.ok) { throw 'Installed paths or registry failed diagnostics' }
    foreach ($browser in 'Chrome','Edge','Firefox') {
        if ($report.nativeMessaging.$browser.status -ne 'ok') { throw "Missing $browser registration" }
    }
    & $exe start
    if ($LASTEXITCODE) { throw 'Cannot start' }
    New-YopoTestRelease 1800000001
    & $exe update
    if ($LASTEXITCODE -or (Get-Content $receipt -Raw | ConvertFrom-Json).sequence -ne 1800000001) { throw 'Update failed' }
    & $exe status
    if ($LASTEXITCODE) { throw 'Update did not resume the service' }
    & $exe uninstall
    if ($LASTEXITCODE -or (Test-Path $exe) -or !(Test-Path "$env:YOPO_DATA_DIR\yopo.db")) { throw 'Uninstall failed' }
    for ($i=0; $i -lt 60 -and (Test-Path $app); $i++) { Start-Sleep -Milliseconds 250 }
    if (Test-Path $app) { throw 'CLI image was not cleaned up' }
    foreach ($vendor in 'Google\Chrome','Microsoft\Edge','Mozilla') {
        if (Test-Path "HKCU:\Software\$vendor\NativeMessagingHosts\app.yopo.native") { throw 'Orphan registration' }
    }
    Write-Output 'Verified managed install, native registrations, CLI update of running daemon and data retention.'
} finally {
    $rsa.Dispose()
}
