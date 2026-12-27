#requires -Version 5.1
# Exercise the standalone, packaged script, including its file and registry
# transactions. Relocate BOTH roots before invoking any registration.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$token = 'YopoNativeTest-' + [guid]::NewGuid().ToString('N')
$parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$dir = [IO.Path]::GetFullPath((Join-Path $parent $token))
$reg = "Software\$token"
$hive = [Microsoft.Win32.Registry]::CurrentUser
$scriptFile = Join-Path $dir 'scripts\register-host.ps1'
$exe = Join-Path $dir 'yopo.exe'
$original = Join-Path $PSScriptRoot '..\scripts\register-host.ps1'
$source = [IO.File]::ReadAllText($original)
$registryLine = '$keyPath = "Software\$vendor\NativeMessagingHosts\$hostName"'
$folderLine = '$local = [Environment]::GetFolderPath(''LocalApplicationData'')'
if (-not $source.Contains($registryLine) -or -not $source.Contains($folderLine)) {
    throw 'Test isolation requires the registration script to declare both roots.'
}
$source = $source.Replace($registryLine, ('$keyPath = "Software\' + $token + '\$vendor"'))
$source = $source.Replace($folderLine, '$local = Split-Path -Parent $PSScriptRoot')
if ($source.Contains('NativeMessagingHosts\') -or $source.Contains("GetFolderPath(") -or
    (Test-Path -LiteralPath $dir) -or (Test-Path -LiteralPath "HKCU:\$reg")) {
    throw 'Cannot isolate the registration test.'
}

function Assert-YopoTest([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-YopoRejected([scriptblock]$Run, [string]$Expected) {
    try { & $Run | Out-Null }
    catch {
        if ($_.Exception.Message -like "*$Expected*") { return }
        throw
    }
    throw "Expected rejection: $Expected"
}

function Assert-YopoManifest([string]$Vendor, [string[]]$Ids) {
    $key = $hive.OpenSubKey("$reg\$Vendor")
    if ($null -eq $key) { throw "Missing $Vendor registration." }
    try {
        $file = $key.GetValue('')
        $m = [IO.File]::ReadAllText($file) | ConvertFrom-Json
        Assert-YopoTest ($m.path -ieq $exe -and $m.type -ceq 'stdio' -and $m.name -ceq 'app.yopo.native') 'Wrong host'
        Assert-YopoTest ($key.GetValue('YopoManifestHash') -ceq (Get-FileHash -LiteralPath $file).Hash) 'Wrong hash'
        if ($Vendor -eq 'Mozilla') {
            Assert-YopoTest (($m.allowed_extensions -join ',') -ceq ($Ids -join ',')) 'Wrong Gecko allowlist'
        } else {
            $origins = @($Ids | ForEach-Object { "chrome-extension://$_/" })
            Assert-YopoTest (($m.allowed_origins -join ',') -ceq ($origins -join ',')) 'Wrong Chromium allowlist'
        }
    } finally { $key.Dispose() }
}

$chrome = 'amgcoppimcnphahjpmimgonlleiflgdk'
$edge = 'boekofglnhkncggdoiockcnokmbdfeci'
$dev = 'abcdefghijklmnopabcdefghijklmnop'
$file = Join-Path $dir 'Yopo\app.yopo.native.Chrome.json'
[void][IO.Directory]::CreateDirectory($dir)
try {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $scriptFile))
    [IO.File]::WriteAllText($scriptFile, $source)
    [IO.File]::WriteAllText($exe, 'test fixture only')
    & $scriptFile -Browser Chrome -Store -WhatIf
    Assert-YopoTest (-not (Test-Path -LiteralPath "HKCU:\$reg")) 'Dry run created a key'
    & $scriptFile -Browser Chrome -ExtensionId $dev | Out-Null
    Assert-YopoManifest 'Google\Chrome' @($dev)
    $before = (Get-FileHash -LiteralPath $file).Hash
    & $scriptFile -Browser Chrome -Store -WhatIf
    Assert-YopoTest ($before -ceq (Get-FileHash -LiteralPath $file).Hash) 'Dry run changed a file'
    Assert-YopoRejected { & $scriptFile -Browser Chrome -ExtensionId $edge } 'existing ID'
    Assert-YopoRejected { & $scriptFile -Browser Chrome -Store -ExtensionId $edge } 'not both'
    Assert-YopoRejected { & $scriptFile -Browser Chrome -ExtensionId '*' } '32 lowercase'
    Assert-YopoRejected { & $scriptFile -Browser Firefox -ExtensionId $dev } 'fixed add-on ID'
    Assert-YopoRejected { & $scriptFile -Browser Chrome -Store -Executable (Join-Path $dir 'absent.exe') } 'not found'
    & $scriptFile -Browser Chrome -Store | Out-Null
    Assert-YopoManifest 'Google\Chrome' @($dev, $chrome)
    $paired = [IO.File]::ReadAllBytes($file)
    & $scriptFile -Browser Chrome -Store | Out-Null
    & $scriptFile -Browser Chrome -ExtensionId $dev | Out-Null
    & $scriptFile -Browser Chrome -ExtensionId $edge -Unregister | Out-Null
    Assert-YopoManifest 'Google\Chrome' @($dev, $chrome)
    [IO.File]::AppendAllText($file, ' ')
    Assert-YopoRejected { & $scriptFile -Browser Chrome -Store -Unregister } 'manifest has changed'
    [IO.File]::WriteAllBytes($file, $paired)
    & $scriptFile -Browser Chrome -Store -Unregister | Out-Null
    Assert-YopoManifest 'Google\Chrome' @($dev)
    & $scriptFile -Browser Chrome -Store | Out-Null
    & $scriptFile -Browser Chrome -ExtensionId $dev -Unregister | Out-Null
    Assert-YopoManifest 'Google\Chrome' @($chrome)
    & $scriptFile -Browser Edge -Store | Out-Null
    & $scriptFile -Browser Firefox -Store | Out-Null
    & $scriptFile -Browser Firefox | Out-Null
    Assert-YopoManifest 'Microsoft\Edge' @($edge)
    Assert-YopoManifest 'Mozilla' @('yopo@local.yopo.app')
    foreach ($browser in 'Chrome','Edge','Firefox') {
        & $scriptFile -Browser $browser -Store -Unregister | Out-Null
    }
    Assert-YopoTest (@(Get-ChildItem -LiteralPath (Join-Path $dir 'Yopo') -Force).Count -eq 0) 'Residual manifests'
    Write-Output "Native registration checks passed on PowerShell $($PSVersionTable.PSVersion)"
} finally {
    if ($reg -cmatch '^Software\\YopoNativeTest-[0-9a-f]{32}$') {
        $hive.DeleteSubKeyTree($reg, $false)
    }
    $resolved = (Resolve-Path -LiteralPath $dir).Path
    if ($resolved -ieq $dir -and (Split-Path -Parent $resolved) -ieq $parent.TrimEnd('\') -and
        (Split-Path -Leaf $resolved) -ceq $token) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
