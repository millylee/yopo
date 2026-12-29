#requires -Version 7.4
# Local CLI integration test. Use a freshly built executable. Native host
# registration and user PATH live under one unique, disposable HKCU key.
param([Parameter(Mandatory)][string]$Executable)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$token = 'YopoRealSetupTest-' + [guid]::NewGuid().ToString('N')
$parentDir = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$dir = Join-Path $parentDir $token
$reg = "Software\$token"
$saved = @{}
foreach ($key in 'Path','YOPO_TEST_CHANNEL','YOPO_DATA_DIR','YOPO_PORT','YOPO_TRAY') {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
}
$env:YOPO_TEST_CHANNEL = $dir
$env:YOPO_DATA_DIR = Join-Path $dir 'private-data'
$env:YOPO_PORT = '0'
$env:YOPO_TRAY = '0'
$exe = Join-Path $dir 'Programs\Yopo\yopo.exe'
$receipt = Join-Path $dir 'Programs\Yopo\.yopo-install\receipt.json'
$package = Join-Path $dir 'desktop.zip'
$leaf = 'Yopo-0.9.1-Windows-x64-Store'
$bundle = Join-Path $dir $leaf
$bootstrap = Join-Path $bundle 'install.ps1'
$hive = [Microsoft.Win32.Registry]::CurrentUser
$rsa = [Security.Cryptography.RSA]::Create(3072)
if (Test-Path $dir) { throw 'Occupied directory.' }
if (Test-Path "HKCU:\$reg") { throw 'Occupied hive.' }
[void][IO.Directory]::CreateDirectory((Join-Path $bundle 'scripts'))
$fakeHive = $hive.CreateSubKey($reg)
$fakeHive.CreateSubKey('Environment').Dispose()
$components = @('install.ps1', 'windows-manage.ps1', 'register-host.ps1')
try {
    foreach ($component in $components) {
        $src = [IO.File]::ReadAllText((Resolve-Path "scripts/$component"))
        $src = $src.Replace("[Environment]::GetFolderPath('LocalApplicationData')", '$env:YOPO_TEST_CHANNEL')
        $src = $src.Replace('[Microsoft.Win32.Registry]::CurrentUser', ('[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('''+$reg+''', $true)'))
        $src = $src.Replace('try { Send-YopoPathChange }','try { }')
        $src = $src.Replace('Start-Process -FilePath $powershellExe', 'Start-Process -RedirectStandardError (Join-Path $env:YOPO_TEST_CHANNEL ("error-" + $CallerPid)) -FilePath $powershellExe')
        $src = $src.Replace('Local\Yopo.Windows.Setup', "Local\$token")
        $src = $src.Replace("[Diagnostics.Process]::GetProcessesByName('yopo')", "([Diagnostics.Process]::GetProcessesByName('yopo') | Where-Object { "+'$_.Path -ieq $exe })')
        $modulus = [Convert]::ToBase64String($rsa.ExportParameters($false).Modulus)
        $src = $src -creplace "(?m)^\x24modulus = '[A-Za-z0-9+/]{512}'", ('$$modulus' + " = '$modulus'")
        $src = $src.Replace('$client.DownloadData("$site/install/manifest-v1.txt")', '[IO.File]::ReadAllBytes("$env:YOPO_TEST_CHANNEL\manifest")')
        $src = $src.Replace('$client.DownloadData($release.Url)', '[IO.File]::ReadAllBytes("$env:YOPO_TEST_CHANNEL\desktop.zip")')
        if ($src.Contains('GetFolderPath(') -or $src.Contains('DownloadData(') -or $src.Contains('try { Send-YopoPathChange }')) { throw 'No test isolation.' }
        if ($component -ne 'windows-manage.ps1' -and -not $src.Contains("OpenSubKey('$reg'")) { throw 'Bad fake registry.' }
        if ($component -eq 'install.ps1' -and -not $src.Contains($modulus)) { throw 'Wrong modulus.' }
        $dest = if ($component -eq 'register-host.ps1') { Join-Path $bundle "scripts\$component" } else { Join-Path $bundle $component }
        [IO.File]::WriteAllText($dest, $src)
    }
    [IO.File]::Copy((Resolve-Path -LiteralPath $Executable), (Join-Path $bundle 'yopo.exe'))
    function New-CliTestRelease([int]$Sequence) {
        [IO.File]::WriteAllText((Join-Path $bundle 'README.txt'), "Fixture $Sequence")
        Compress-Archive -Path $bundle -DestinationPath $package -Force
        $sha = (Get-FileHash $package).Hash.ToLowerInvariant()
        $lines = @('yopo-install-v1','version 0.9.1', ('build ' + 'b' * 40), "sequence $Sequence", 'source pages',
            "windows-x64 $sha Yopo-Windows-x64-Store.zip")
        foreach ($name in 'linux-x64','linux-arm64','macos-x64','macos-arm64') {
            $lines += "$name $sha yopo-0.9.1-$name.tar.gz"
        }
        $body = ($lines -join [char]10) + [char]10
        $signature = $rsa.SignData([Text.Encoding]::ASCII.GetBytes($body),
            [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        [IO.File]::WriteAllText((Join-Path $dir 'manifest'), [Convert]::ToBase64String($signature) + [char]10 + $body)
    }
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
    New-CliTestRelease 1800000000
    & $bootstrap -NoOpen
    if (!(Test-Path $exe)) { throw 'No CLI installed' }
    foreach ($vendor in 'Google\Chrome','Microsoft\Edge','Mozilla') {
        if (!(Test-Path "HKCU:\$reg\Software\$vendor\NativeMessagingHosts\app.yopo.native")) { throw 'Missing registration.' }
    }
    & $exe start
    if ($LASTEXITCODE) { throw 'Cannot start' }
    New-CliTestRelease 1800000001
    & $exe update
    if ($LASTEXITCODE -or (Get-Content $receipt -Raw | ConvertFrom-Json).sequence -ne 1800000001) { throw 'Update failed' }
    & $exe status
    if ($LASTEXITCODE) { throw 'Update did not resume the service' }
    & $exe uninstall
    if ($LASTEXITCODE -or (Test-Path $exe) -or !(Test-Path "$env:YOPO_DATA_DIR\yopo.db")) { throw 'Uninstall failed' }
    foreach ($vendor in 'Google\Chrome','Microsoft\Edge','Mozilla') {
        if (Test-Path "HKCU:\$reg\Software\$vendor\NativeMessagingHosts\app.yopo.native") { throw 'Orphan registration.' }
    }
    $app = Join-Path $dir 'Programs\Yopo'
    for ($idx = 0; $idx -lt 50 -and (Test-Path $app); $idx++) { Start-Sleep -Milliseconds 250 }
    if (Test-Path $app) {
        Get-ChildItem -LiteralPath $app -Recurse -Force | ForEach-Object { Write-Host $_.FullName }
        Get-ChildItem -LiteralPath $dir -Filter 'error-*' | ForEach-Object { Write-Host ([IO.File]::ReadAllText($_.FullName)) }
        throw 'CLI cleanup failed.'
    }
    Write-Output 'PASS: installed real CLI, updated running daemon, verified status, uninstalled, checked cleanup.'
} finally {
    $rsa.Dispose()
    if ([IO.File]::Exists($exe) -and [IO.File]::Exists((Join-Path $env:YOPO_DATA_DIR 'session.json'))) {
        & $exe stop
        Start-Sleep -Milliseconds 500
    }
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    $fakeHive.Dispose()
    if ($reg -cmatch '^Software\\YopoRealSetupTest-[a-f0-9]{32}$') { $hive.DeleteSubKeyTree($reg, $false) }
    $resolved = (Resolve-Path -LiteralPath $dir).Path
    if ($resolved -ieq $dir -and (Split-Path -Parent $resolved) -ieq $parentDir.TrimEnd('\') -and
        (Split-Path -Leaf $resolved) -ceq $token) {
        # Remove regular test files one by one and only delete empty directories.
        $items = @(Get-ChildItem -LiteralPath $resolved -Force -Recurse | Sort-Object { $_.FullName.Length } -Descending)
        foreach ($item in $items) {
            if (-not $item.FullName.StartsWith("$resolved\") -or $item.LinkType) { throw 'Unexpected test path' }
            if ($item.PSIsContainer) { [IO.Directory]::Delete($item.FullName) }
            else { [IO.File]::Delete($item.FullName) }
        }
        [IO.Directory]::Delete($resolved)
    }
}
