#requires -Version 5.1
# Use on release copies only. Keys stay in the Windows certificate store.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [Parameter(Mandatory=$true)][string]$Path,
    [ValidateSet('Verify','Sign')][string]$Mode = 'Verify',
    [ValidatePattern('^[A-Fa-f0-9]{40}$')][string]$Thumbprint,
    [uri]$TimestampServer,
    [string]$SignTool
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$item=Get-Item -LiteralPath $Path
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $item.Name -notmatch '^(yopo|Yopo-Setup-\d+\.\d+\.\d+-windows-x64)\.exe$') {
    throw 'Expected a regular Yopo executable or installer.'
}
$file=$item.FullName
if ($Mode -eq 'Sign') {
    if (-not $Thumbprint -or -not $TimestampServer -or $TimestampServer.Scheme -ne 'https' -or
        $TimestampServer.UserInfo -or $TimestampServer.Query -or $TimestampServer.Fragment) {
        throw 'Provide a current-user certificate thumbprint and your HTTPS RFC 3161 timestamp URL.'
    }
    if (-not $PSCmdlet.ShouldProcess($file,'Apply an Authenticode signature and request a trusted timestamp')) { return }
    $cert=Get-Item -LiteralPath "Cert:\CurrentUser\My\$Thumbprint"
    $now=Get-Date
    if (-not $cert.HasPrivateKey -or $cert.NotAfter -le $now -or $cert.NotBefore -gt $now -or
        $cert.EnhancedKeyUsageList.ObjectId.Value -notcontains '1.3.6.1.5.5.7.3.3') {
        throw 'A valid code signing certificate with an accessible private key is required.'
    }
    if (-not $SignTool) { $SignTool=(Get-Command signtool.exe -CommandType Application).Source }
    if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned') {
        throw 'Refusing to replace an existing or malformed signature.'
    }
    & $SignTool sign /sha1 $Thumbprint /fd SHA256 /tr $TimestampServer.AbsoluteUri /td SHA256 $file
    if ($LASTEXITCODE) { throw 'Signing failed. Do not distribute this file.' }
}
$result=Get-AuthenticodeSignature -LiteralPath $file
if ($result.Status -ne 'Valid' -or -not $result.TimeStamperCertificate) {
    throw "A trusted timestamped signature is required. Current status is $($result.Status)."
}
if ($Thumbprint -and $result.SignerCertificate.Thumbprint -ine $Thumbprint) { throw 'Unexpected signer.' }
[pscustomobject]@{
    File=$file
    Publisher=$result.SignerCertificate.Subject
    SHA256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
}
