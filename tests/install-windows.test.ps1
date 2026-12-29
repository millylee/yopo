#requires -Version 5.1
# Test the bootstrap + archive + native hosts together, without touching real
# downloads, installed apps, browser keys, services or the user's PATH.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$token = 'YopoSetupTest-' + [guid]::NewGuid().ToString('N')
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$sandbox = Join-Path $tempRoot $token
$reg = "Software\$token"
$hive = [Microsoft.Win32.Registry]::CurrentUser
$src = Join-Path $PSScriptRoot '..\scripts'
$boot = [IO.File]::ReadAllText((Join-Path $src 'install.ps1'))
$manage = [IO.File]::ReadAllText((Join-Path $src 'windows-manage.ps1'))
$helper = [IO.File]::ReadAllText((Join-Path $src 'register-host.ps1'))
$ascii = [Text.Encoding]::ASCII
$rsa = [Security.Cryptography.RSACryptoServiceProvider]::new(3072)
$rsa.PersistKeyInCsp = $false
$testModulus = [Convert]::ToBase64String($rsa.ExportParameters($false).Modulus)
$boot = $boot -creplace "(?m)^\x24modulus = '[A-Za-z0-9+/]{512}'", ('$$modulus' + " = '$testModulus'")
$boot = $boot.Replace('$client.DownloadData("$site/install/manifest-v1.txt")', '$testManifest')
$boot = $boot.Replace('$client.DownloadData($release.Url)', '$testArchive')
$manage = $manage.Replace("[Diagnostics.Process]::GetProcessesByName('yopo')", '$testProcesses')
$manage = $manage.Replace('& $exe $Operation | Out-Null', '$LASTEXITCODE = Invoke-TestControl $Operation')
$manage = $manage.Replace('try { Send-YopoPathChange }', 'try { }')
$manage = $manage.Replace('& $exe open', '[IO.File]::AppendAllText((Join-Path $sandbox ''opened''), ''1''); $LASTEXITCODE = 0')
$manage = $manage.Replace('Local\Yopo.Windows.Setup', "Local\$token")
$manage = $manage.Replace('if ($after -cne $before) {', 'if ($testFail) { throw "Injected failure" }; if ($after -cne $before) {')
$folder = "[Environment]::GetFolderPath('LocalApplicationData')"
$registry = '[Microsoft.Win32.Registry]::CurrentUser'
$boot = $boot.Replace($folder, '$sandbox').Replace($registry, '$sandboxHive')
$helper = $helper.Replace($folder, '$sandbox').Replace($registry, '$sandboxHive')
$all = $boot + $manage + $helper
if ($all.Contains('DownloadData(') -or $all.Contains('GetFolderPath(') -or $all.Contains($registry) -or
    $all.Contains('GetProcessesByName(') -or $all.Contains('& $exe ') -or $all.Contains('try { Send-YopoPathChange }') -or
    -not $boot.Contains($testModulus) -or (Test-Path -LiteralPath $sandbox) -or (Test-Path -LiteralPath "HKCU:\$reg")) {
    throw 'Cannot isolate Windows installer test.'
}

function Assert-Setup([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
function Invoke-TestControl([string]$Operation) {
    $testState.Actions.Add($Operation)
    switch ($Operation) {
        'status' { if ($testState.Running) { return 0 }; return 3 }
        'stop' { $testState.Running = $false; $testDaemon.HasExited = $true }
        'start' {
            if ($testState.BadStart) { $testState.BadStart = $false; return 1 }
            $testState.Running = $true
            $testDaemon.HasExited = $false
        }
        '--version' { }
        default { throw "Unexpected CLI operation: $Operation" }
    }
    return 0
}
function Assert-SetupFailure([scriptblock]$Run, [string]$Expected) {
    try { & $Run | Out-Null }
    catch {
        if ($_.Exception.Message.Contains($Expected)) { return }
        throw
    }
    throw "Expected rejection: $Expected"
}
function New-TestRelease([long]$Sequence, [string]$Source = 'pages') {
    $stream = [IO.MemoryStream]::new()
    $zip = [IO.Compression.ZipArchive]::new($stream, 'Create', $true)
    $files = @{
        'yopo.exe' = "test binary $Sequence"
        'install.ps1' = $boot
        'windows-manage.ps1' = $manage
        'scripts/register-host.ps1' = $helper
        '../escape.txt' = 'never extracted'
    }
    foreach ($name in $files.Keys) {
        $entry = $zip.CreateEntry("Yopo-0.9.1-Windows-x64-Store/$name").Open()
        $bytes = $ascii.GetBytes($files[$name])
        $entry.Write($bytes, 0, $bytes.Length)
        $entry.Dispose()
    }
    $zip.Dispose()
    $script:testArchive = $stream.ToArray()
    $stream.Dispose()
    $sha = [Security.Cryptography.SHA256]::Create()
    $digest = [BitConverter]::ToString($sha.ComputeHash($testArchive)).Replace('-', '').ToLowerInvariant()
    $sha.Dispose()
    $lines = @('yopo-install-v1', 'version 0.9.1', ('build ' + 'a' * 40), "sequence $Sequence", "source $Source",
        "windows-x64 $digest Yopo-Windows-x64-Store.zip")
    foreach ($target in 'linux-x64','linux-arm64','macos-x64','macos-arm64') {
        $lines += "$target $digest yopo-0.9.1-$target.tar.gz"
    }
    $body = ($lines -join [char]10) + [char]10
    $signature = $rsa.SignData($ascii.GetBytes($body), [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $script:testManifest = $ascii.GetBytes([Convert]::ToBase64String($signature) + [char]10 + $body)
}

$oldPath = $env:Path
$oldData = $env:YOPO_DATA_DIR
$install = Join-Path $sandbox 'install.ps1'
$register = Join-Path $sandbox 'register-host.ps1'
$dest = Join-Path $sandbox 'Programs\Yopo'
$binary = Join-Path $dest 'yopo.exe'
$localScript = Join-Path $dest '.yopo-install\install.ps1'
$preview = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\Yopo.Windows.Preview_is1'
$testProcesses = @()
$testState = @{ Actions = [Collections.Generic.List[string]]::new(); Running = $false; BadStart = $false }
$testDaemon = [pscustomobject]@{
    SessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
    Id = 123
    HasExited = $false
    MainModule = @{ FileName = $binary }
}
$testDaemon | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { return $this.HasExited }
$testFail = $false
$initialPath = '%SystemRoot%\System32;C:\My Tools'
[void][IO.Directory]::CreateDirectory($sandbox)
$sandboxHive = $hive.CreateSubKey($reg)
$environmentKey = $sandboxHive.CreateSubKey('Environment')
try {
    $env:Path = "$env:SystemRoot\System32"
    $env:YOPO_DATA_DIR = Join-Path $sandbox 'Yopo'
    [void][IO.Directory]::CreateDirectory($env:YOPO_DATA_DIR)
    $database = Join-Path $env:YOPO_DATA_DIR 'yopo.db'
    [IO.File]::WriteAllText($database, 'untouched bookmarks')
    $environmentKey.SetValue('Path', $initialPath, 'ExpandString')
    [IO.File]::WriteAllText($install, $boot)
    [IO.File]::WriteAllText($register, $helper)

    New-TestRelease 1800000001
    & $install -VerifyOnly
    Assert-Setup (-not (Test-Path -LiteralPath $dest)) 'Verification installed files'
    $testManifest[0] = if ($testManifest[0] -eq 65) { 66 } else { 65 }
    Assert-SetupFailure { & $install -VerifyOnly } 'release signature'
    New-TestRelease 1800000002 'github'
    $testArchive[0] = 0
    Assert-SetupFailure { & $install -VerifyOnly } 'SHA-256 mismatch'
    New-TestRelease 1800000003
    $sandboxHive.CreateSubKey($preview).Dispose()
    Assert-SetupFailure { & $install } 'preview installer'
    $sandboxHive.DeleteSubKey($preview)
    $testFail = $true
    Assert-SetupFailure { & $install } 'Injected failure'
    Assert-Setup (-not (Test-Path -LiteralPath $dest)) 'Incomplete rollback'
    $testFail = $false

    & { $Action = 'unchanged'; $boot | Invoke-Expression; Assert-Setup ($Action -ceq 'unchanged') 'Leaked installer variables' }
    Assert-Setup ([IO.File]::ReadAllText($binary) -ceq 'test binary 1800000003') 'Wrong install'
    Assert-Setup ([IO.File]::ReadAllText((Join-Path $sandbox 'opened')) -ceq '1') 'Did not open'
    Assert-Setup ($environmentKey.GetValue('Path',$null,'DoNotExpandEnvironmentNames') -ceq "$initialPath;$dest") 'Wrong PATH'
    foreach ($browser in 'Chrome','Edge','Firefox') {
        $info = & $register -Browser $browser -Store -Inspect
        Assert-Setup ($info.Path -ieq $binary -and $info.StoreRegistered) "Missing $browser"
    }
    & $register -Browser Edge -Store -Unregister
    & $install
    Assert-Setup ((& $register -Browser Edge -Store -Inspect).StoreRegistered) 'Reinstall did not repair host'
    Assert-Setup ([IO.File]::ReadAllText((Join-Path $sandbox 'opened')) -ceq '1') 'Reopened browser'
    $testProcesses = @($testDaemon)
    $testState.Actions.Clear()
    & $localScript -Action update
    Assert-Setup (-not $testState.Actions.Count) 'Same version restarted the daemon'
    $testDaemon.MainModule.FileName = 'C:\another\yopo.exe'
    Assert-SetupFailure { & $localScript -Action uninstall } 'in use'
    $testDaemon.MainModule.FileName = $binary
    New-TestRelease 1800000001
    Assert-SetupFailure { & $localScript -Action update } 'older'
    New-TestRelease 1800000004 'github'
    $testState.BadStart = $true
    Assert-SetupFailure { & $localScript -Action update } 'startup check failed'
    Assert-Setup ($testState.Running -and [IO.File]::ReadAllText($binary) -ceq 'test binary 1800000003') 'Service rollback failed'
    & $localScript -Action update
    Assert-Setup ($testState.Running) 'Did not restart service after update'
    Assert-Setup ([IO.File]::ReadAllText($binary) -ceq 'test binary 1800000004') 'Update failed'
    [IO.File]::AppendAllText($binary, ' externally changed')
    Assert-SetupFailure { & $localScript -Action uninstall } 'Installed file changed'
    [IO.File]::WriteAllText($binary, 'test binary 1800000004')
    $foreign = Join-Path $dest 'private.txt'
    [IO.File]::WriteAllText($foreign, 'private')
    & $localScript -Action uninstall
    Assert-Setup (-not $testState.Running) 'Daemon left running on uninstall'
    Assert-Setup (-not (Test-Path -LiteralPath $binary) -and [IO.File]::Exists($foreign)) 'Unsafe uninstall'
    Assert-Setup ($environmentKey.GetValue('Path',$null,'DoNotExpandEnvironmentNames') -ceq $initialPath) 'PATH not restored'

    $legacy = Join-Path $sandbox 'Manual setup'
    $oldExe = Join-Path $legacy 'yopo.exe'
    $oldScript = Join-Path $legacy '.yopo-install\install.ps1'
    [void][IO.Directory]::CreateDirectory($legacy)
    $oldImage = 'yopo [open|serve|native|status|stop ... daemon.lock'
    [IO.File]::WriteAllText($oldExe, $oldImage)
    $devId = 'abcdefghijklmnopabcdefghijklmnop'
    & $register -Browser Chrome -ExtensionId $devId -Executable $oldExe
    & $register -Browser Firefox -Store -Executable $oldExe
    [IO.File]::WriteAllText($binary, 'unrelated')
    Assert-SetupFailure { & $install } 'Multiple Yopo'
    [IO.File]::Delete($binary)
    & $install -NoOpen
    $chrome = & $register -Browser Chrome -Store -Inspect
    Assert-Setup ($chrome.StoreRegistered -and $chrome.HasDevelopmentId -and $chrome.Path -ieq $oldExe) 'Lost dev ID'
    & $oldScript -Action uninstall
    $chrome = & $register -Browser Chrome -Store -Inspect
    Assert-Setup (-not $chrome.StoreRegistered -and $chrome.HasDevelopmentId) 'Lost old registration'
    Assert-Setup ((& $register -Browser Firefox -Store -Inspect).StoreRegistered) 'Lost earlier store ID'
    Assert-Setup ([IO.File]::ReadAllText($oldExe) -ceq $oldImage) 'Lost manual executable'
    Assert-Setup ([IO.File]::ReadAllText($database) -ceq 'untouched bookmarks') 'Data changed'
    Write-Output "Windows setup checks passed on PowerShell $($PSVersionTable.PSVersion)"
} finally {
    $env:Path = $oldPath
    $env:YOPO_DATA_DIR = $oldData
    $rsa.Dispose()
    $environmentKey.Dispose()
    $sandboxHive.Dispose()
    if ($reg -cmatch '^Software\\YopoSetupTest-[a-f0-9]{32}$') { $hive.DeleteSubKeyTree($reg, $false) }
    $resolved = (Resolve-Path -LiteralPath $sandbox).Path
    if ($resolved -ieq $sandbox -and (Split-Path -Parent $resolved) -ieq $tempRoot.TrimEnd('\') -and
        (Split-Path -Leaf $resolved) -ceq $token) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
