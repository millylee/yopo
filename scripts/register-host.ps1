#requires -Version 5.1
<#
.SYNOPSIS
Registers the Yopo native messaging host for one browser and the current user.
.EXAMPLE
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId abcdefghijklmnopabcdefghijklmnop -WhatIf
.EXAMPLE
.\scripts\register-host.ps1 -Browser Edge -ExtensionId abcdefghijklmnopabcdefghijklmnop -Unregister
.EXAMPLE
.\scripts\register-host.ps1 -Browser Firefox -WhatIf
.NOTES
Chrome and Edge require the ID shown by the browser's extensions page.
Firefox uses the fixed Yopo add-on ID. Keep the executable in its
installed location. Unregister before moving it or changing the extension ID.
#>
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Register')]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Chrome', 'Edge', 'Firefox')]
    [string]$Browser,

    [Parameter()]
    [string]$ExtensionId,

    [Parameter(ParameterSetName = 'Register')]
    [ValidateNotNullOrEmpty()]
    [string]$Executable,

    [Parameter(Mandatory = $true, ParameterSetName = 'Unregister')]
    [switch]$Unregister
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This script supports Windows only.' }

$hostName = 'app.yopo.native'
if ($Browser -eq 'Firefox') {
    $browserName = 'Firefox'
    $vendor = 'Mozilla'
    $geckoId = 'yopo@local.yopo.app'
    if ($PSBoundParameters.ContainsKey('ExtensionId') -and $ExtensionId -cne $geckoId) {
        throw "Firefox uses the fixed add-on ID $geckoId. Omit -ExtensionId."
    }
    $ExtensionId = $geckoId
    $origin = $ExtensionId
    $manifestName = "$hostName.json"
} else {
    if ($ExtensionId -cnotmatch '\A[a-p]{32}\z') {
        throw 'Chrome and Edge require -ExtensionId with 32 lowercase letters from a to p.'
    }
    $vendor = if ($Browser -eq 'Chrome') { 'Google\Chrome' } else { 'Microsoft\Edge' }
    $browserName = if ($Browser -eq 'Chrome') { 'Chrome' } else { 'Edge' }
    $origin = "chrome-extension://$ExtensionId/"
    $manifestName = "$hostName.$browserName.json"
}
$keyPath = "Software\$vendor\NativeMessagingHosts\$hostName"
$userHive = [Microsoft.Win32.Registry]::CurrentUser
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $local) { throw 'Cannot locate the current user data directory.' }
$dir = Join-Path $local 'Yopo'
$manifest = Join-Path $dir $manifestName
$owner = "yopo-register-host-v1/$browserName/$ExtensionId"

foreach ($p in @($dir, $manifest)) {
    if ((Test-Path -LiteralPath $p) -and
        ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing to modify a link or junction: $p"
    }
}

# A matching name alone never authorizes replacement or deletion.
$key = $userHive.OpenSubKey($keyPath)
$exists = $null -ne $key
if ($exists) {
    try {
        if ($key.GetValue('YopoOwner') -cne $owner -or
            $key.GetValue('') -ine $manifest -or $key.SubKeyCount -ne 0 -or
            $key.ValueCount -ne 3 -or -not $key.GetValue('YopoManifestHash')) {
            throw "Refusing to modify an unrelated registration at HKCU\$keyPath."
        }
        $expectedHash = $key.GetValue('YopoManifestHash')
    } finally {
        $key.Dispose()
    }
    if (Test-Path -LiteralPath $manifest) {
        if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -cne $expectedHash) {
            throw "The manifest has changed. Refusing to modify it: $manifest"
        }
    } elseif (-not $Unregister) {
        throw 'Missing manifest. Unregister this host first, then register again.'
    }
}

if ($Unregister) {
    if (-not $exists) {
        Write-Output "No current-user $browserName registration at HKCU\$keyPath."
        return
    }
    if ($PSCmdlet.ShouldProcess("HKCU\$keyPath and $manifest", "Unregister $origin")) {
        $userHive.DeleteSubKey($keyPath)
        if (Test-Path -LiteralPath $manifest -PathType Leaf) {
            Remove-Item -LiteralPath $manifest
        }
        Write-Output "Unregistered $browserName for this user. Yopo data was retained."
    }
    return
}

if (-not $Executable) {
    $root = Split-Path -Parent $PSScriptRoot
    $Executable = Join-Path $root 'target\release\yopo.exe'
    $packaged = Join-Path $root 'yopo.exe'
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf) -and
        (Test-Path -LiteralPath $packaged -PathType Leaf)) {
        $Executable = $packaged
    }
}
$exe = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Executable)
if ($exe -notmatch '^[A-Za-z]:\\.+\.exe$') { throw 'Specify a local Windows .exe file.' }
if (-not $WhatIfPreference -and -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Executable not found: $exe. Build with cargo build --release or pass -Executable."
}
if ($exists) {
    $current = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
    if ($current.path -ine $exe) { throw 'Unregister the previous Yopo executable first.' }
    Write-Output "Already registered for $browserName and $origin at $exe."
    return
}
if (Test-Path -LiteralPath $manifest) { throw "Refusing to overwrite an existing file: $manifest" }

$definition = [ordered]@{
    name = $hostName
    description = 'Yopo Native Messaging Host'
    path = $exe
    type = 'stdio'
}
if ($Browser -eq 'Firefox') {
    $definition['allowed_extensions'] = @($ExtensionId)
} else {
    $definition['allowed_origins'] = @($origin)
}
$content = $definition | ConvertTo-Json

if (-not $PSCmdlet.ShouldProcess("HKCU\$keyPath and $manifest", "Register $exe for $origin")) { return }
[void][IO.Directory]::CreateDirectory($dir)
$bytes = [Text.UTF8Encoding]::new($false).GetBytes($content)
$stream = [IO.File]::Open($manifest, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
$created = $false
try {
    try {
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
    $hash = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
    $newKey = $userHive.CreateSubKey($keyPath)
    try {
        if ($newKey.ValueCount -ne 0 -or $newKey.SubKeyCount -ne 0) {
            throw 'Another registration appeared. Refusing to overwrite it.'
        }
        $created = $true
        $newKey.SetValue('YopoOwner', $owner)
        $newKey.SetValue('YopoManifestHash', $hash)
        $newKey.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String)
    } finally {
        $newKey.Dispose()
    }
} catch {
    if ($created) { $userHive.DeleteSubKey($keyPath, $false) }
    Remove-Item -LiteralPath $manifest
    throw
}
Write-Output "Registered $browserName for $origin at $exe."
