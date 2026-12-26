#requires -Version 5.1
# For Yopo's unpacked builds only. The browser must reload the same extension.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [Parameter(Mandatory=$true)][ValidateSet('Enable','Disable')][string]$Mode,
    [string]$ExtensionDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'apps\extension')
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $ExtensionDirectory).Path
$path=Join-Path $root 'manifest.json'
foreach($item in $root,$path,(Join-Path $root 'dashboard.html'),(Join-Path $root '_locales\en\messages.json')) {
    if ((Get-Item -LiteralPath $item).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing linked files.' }
}
$raw=[IO.File]::ReadAllText($path)
$m=$raw|ConvertFrom-Json
if ($m.name -ne '__MSG_extensionName__' -or
    ([IO.File]::ReadAllText((Join-Path $root '_locales\en\messages.json'))|ConvertFrom-Json).extensionName.message -notlike 'Yopo *') {
    throw 'Specify the original unpacked Yopo extension folder.'
}
$usingPage=$null -ne $m.PSObject.Properties['chrome_url_overrides']
if ($usingPage -and ($m.chrome_url_overrides.newtab -ne 'dashboard.html' -or @($m.chrome_url_overrides.PSObject.Properties).Count -ne 1)) {
    throw 'Refusing to replace an unrelated override.'
}
if ($usingPage -eq ($Mode -eq 'Enable')) { Write-Output 'Already configured.'; return }
if (-not $PSCmdlet.ShouldProcess($path,"$Mode the Yopo new tab page")) { return }
if($Mode -eq 'Enable'){ $m|Add-Member -NotePropertyName chrome_url_overrides -NotePropertyValue @{newtab='dashboard.html'} }
else { $m.PSObject.Properties.Remove('chrome_url_overrides') }
$temp=$path+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
[IO.File]::WriteAllText($temp,($m|ConvertTo-Json -Depth 64 -Compress),[Text.UTF8Encoding]::new($false))
if([IO.File]::ReadAllText($path) -cne $raw){throw 'Manifest changed. Check the original folder and retry.'}
[IO.File]::Replace($temp,$path,($path+'.previous'))
Write-Output 'Reload Yopo in the browser extensions page. Keep the original folder and extension ID.'
