#requires -Version 5.1
<#
.SYNOPSIS
Registers the Yopo native messaging host for one browser and the current user.
.EXAMPLE
.\scripts\register-host.ps1 -Browser Chrome -Store
.EXAMPLE
.\scripts\register-host.ps1 -Browser Edge -Store -Unregister
.EXAMPLE
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId abcdefghijklmnopabcdefghijklmnop -WhatIf
.EXAMPLE
.\scripts\register-host.ps1 -Browser Edge -ExtensionId abcdefghijklmnopabcdefghijklmnop -Unregister
.EXAMPLE
.\scripts\register-host.ps1 -Browser Firefox -WhatIf
.NOTES
Use -Store for the published browser ID. An existing script-owned Chromium
development registration for this executable can coexist with the store ID.
Unregister removes only the specified ID. Firefox uses the fixed Gecko ID.
#>
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Register')]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Chrome', 'Edge', 'Firefox')]
    [string]$Browser,

    [Parameter()]
    [string]$ExtensionId,

    [switch]$Store,

    [Parameter(ParameterSetName = 'Register')]
    [ValidateNotNullOrEmpty()]
    [string]$Executable,

    [Parameter(Mandatory = $true, ParameterSetName = 'Unregister')]
    [switch]$Unregister,

    # The installer needs the same ownership checks as register/unregister
    # before it changes any files or adds a store ID to a development host.
    [Parameter(Mandatory = $true, ParameterSetName = 'Inspect')]
    [switch]$Inspect
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This script supports Windows only.' }

$hostName = 'app.yopo.native'
$storeIds = @{
    Chrome = 'amgcoppimcnphahjpmimgonlleiflgdk'
    Edge = 'boekofglnhkncggdoiockcnokmbdfeci'
    Firefox = 'yopo@local.yopo.app'
}
$storeId = $storeIds[$Browser]
if ($Store -and $PSBoundParameters.ContainsKey('ExtensionId')) {
    throw 'Specify either -Store or -ExtensionId, not both.'
}
if ($Store) { $ExtensionId = $storeId }
if ($Browser -eq 'Firefox') {
    $browserName = 'Firefox'
    $vendor = 'Mozilla'
    $geckoId = $storeId
    if ($PSBoundParameters.ContainsKey('ExtensionId') -and $ExtensionId -cne $geckoId) {
        throw "Firefox uses the fixed add-on ID $geckoId. Omit -ExtensionId."
    }
    $ExtensionId = $geckoId
    $origin = $ExtensionId
    $manifestName = "$hostName.json"
} else {
    if ($ExtensionId -cnotmatch '\A[a-p]{32}\z') {
        throw 'Chrome and Edge require -Store or -ExtensionId with 32 lowercase letters from a to p.'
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

# Single-ID registrations stay readable by the original script. A paired
# registration has a distinct owner so the old uninstaller cannot remove both.
function Get-YopoRegistrationOwner([string[]]$Ids) {
    "yopo-register-host-v$($Ids.Count)/$browserName/$($Ids -join '/')"
}

# Windows PowerShell 5.1's Get-FileHash can return no value under -WhatIf.
function Get-YopoHostHash([string]$File) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($File)
        try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}

function Set-YopoRegistrationIds([string[]]$Ids) {
    $current.allowed_origins = @($Ids | ForEach-Object { "chrome-extension://$_/" })
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($current | ConvertTo-Json))
    $nextOwner = Get-YopoRegistrationOwner $Ids
    $stage = "$manifest.$([guid]::NewGuid().ToString('N')).tmp"
    $previous = "$stage.previous"
    $entry = $userHive.OpenSubKey($keyPath, $true)
    if ($null -eq $entry) { throw 'Host registration disappeared. Retry.' }
    try {
        [IO.File]::WriteAllBytes($stage, $bytes)
        $nextHash = Get-YopoHostHash $stage
        if ($entry.GetValue('YopoOwner') -cne $originalOwner -or
            $entry.GetValue('YopoManifestHash') -cne $expectedHash -or
            $entry.GetValue('') -ine $manifest -or $entry.ValueCount -ne 3 -or
            $entry.SubKeyCount -ne 0 -or
            (Get-YopoHostHash $manifest) -cne $expectedHash) {
            throw 'Host registration changed. Retry.'
        }
        # Keep the old manifest until both registry writes succeed.
        [IO.File]::Replace($stage, $manifest, $previous)
        try {
            $entry.SetValue('YopoOwner', $nextOwner)
            $entry.SetValue('YopoManifestHash', $nextHash)
        } catch {
            [IO.File]::Replace($previous, $manifest, $stage)
            $entry.SetValue('YopoOwner', $originalOwner)
            $entry.SetValue('YopoManifestHash', $expectedHash)
            throw
        }
        [IO.File]::Delete($previous)
    } finally {
        $entry.Dispose()
        if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
    }
}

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
        $originalOwner = $key.GetValue('YopoOwner')
        if (-not $originalOwner -or
            $key.GetValue('') -ine $manifest -or $key.SubKeyCount -ne 0 -or
            $key.ValueCount -ne 3 -or -not $key.GetValue('YopoManifestHash')) {
            throw "Refusing to modify an unrelated registration at HKCU\$keyPath."
        }
        $expectedHash = $key.GetValue('YopoManifestHash')
    } finally {
        $key.Dispose()
    }
    if (Test-Path -LiteralPath $manifest) {
        if ((Get-YopoHostHash $manifest) -cne $expectedHash) {
            throw "The manifest has changed. Refusing to modify it: $manifest"
        }
        $current = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
        if ($current.name -cne $hostName -or $current.type -cne 'stdio') {
            throw 'Unexpected native host definition.'
        }
        if ($Browser -eq 'Firefox') {
            $registered = @($current.allowed_extensions)
            if ($registered.Count -ne 1 -or $registered[0] -cne $storeId) {
                throw 'Unexpected Firefox host ID.'
            }
        } else {
            $registered = @(foreach ($url in $current.allowed_origins) {
                if ($url -cnotmatch '\Achrome-extension://([a-p]{32})/\z') {
                    throw 'Unexpected Chromium origin.'
                }
                $Matches[1]
            })
            if ($registered.Count -notin 1,2 -or ($registered.Count -eq 2 -and
                ($registered[0] -ceq $storeId -or $registered[1] -cne $storeId))) {
                throw 'Unexpected combination of browser IDs.'
            }
        }
        if ($originalOwner -cne (Get-YopoRegistrationOwner $registered)) {
            throw 'The registration owner does not match the manifest.'
        }
    } elseif (-not $Unregister -or $originalOwner -cne $owner) {
        throw 'Missing manifest. Unregister this host first, then register again.'
    } else {
        $registered = @($ExtensionId)
    }
}

if ($Inspect) {
    if (-not $exists -and (Test-Path -LiteralPath $manifest)) {
        throw "Refusing to overwrite an existing file: $manifest"
    }
    [pscustomobject]@{
        Browser = $browserName
        Path = $(if ($exists) { $current.path })
        StoreRegistered = $exists -and $storeId -cin $registered
        HasDevelopmentId = $exists -and ($registered.Count -gt 1 -or $storeId -cnotin $registered)
    }
    return
}

if ($Unregister) {
    if (-not $exists) {
        Write-Output "No current-user $browserName registration at HKCU\$keyPath."
        return
    }
    if ($ExtensionId -cnotin $registered) {
        Write-Output "No $browserName registration for $origin. Existing IDs retained."
        return
    }
    if ($registered.Count -gt 1) {
        if ($PSCmdlet.ShouldProcess($manifest, "Unregister only $origin")) {
            Set-YopoRegistrationIds @($registered | Where-Object { $_ -cne $ExtensionId })
            Write-Output "Unregistered $origin for $browserName. Other IDs retained."
        }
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
    if ($current.path -ine $exe) { throw 'Unregister the previous Yopo executable first.' }
    if ($ExtensionId -cnotin $registered) {
        if ($Browser -eq 'Firefox' -or $registered.Count -ne 1 -or $ExtensionId -cne $storeId) {
            throw 'Refusing to replace an existing ID. Only the matching store ID can be added.'
        }
        if ($PSCmdlet.ShouldProcess($manifest, "Also allow $origin on the existing $browserName host")) {
            Set-YopoRegistrationIds @($registered[0], $storeId)
            Write-Output "Added $origin for $browserName. Existing development ID retained."
        }
        return
    }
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
    $hash = Get-YopoHostHash $manifest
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
