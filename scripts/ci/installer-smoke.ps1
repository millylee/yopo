#requires -Version 7.2
# This smoke modifies only a fresh GitHub-hosted Windows VM. There is no
# bypass flag and no fallback to a developer's data directory.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::Is64BitProcess -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or -not $env:GITHUB_WORKSPACE) {
    throw 'Installer smoke requires a disposable GitHub-hosted Windows runner.'
}

$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
if ($project -ine (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path) { throw 'Unexpected workspace.' }
$app = Join-Path $env:LOCALAPPDATA 'Programs\Yopo'
$data = Join-Path $env:LOCALAPPDATA 'Yopo'
$exe = Join-Path $app 'yopo.exe'
$hostName = 'app.yopo.native'
$uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\Yopo.Windows.Preview_is1'
$browsers = [ordered]@{ Chrome = 'Google\Chrome'; Edge = 'Microsoft\Edge'; Firefox = 'Mozilla' }
$version = (Get-Content -Raw -LiteralPath (Join-Path $project 'apps\extension\package.json') | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected release version.' }
$setup = Join-Path $project "dist\Yopo-Setup-$version-windows-x64.exe"
$expected = (Get-FileHash -LiteralPath (Join-Path $project 'target\release\yopo.exe')).Hash

function Assert-YopoUnregistered {
    $keys = @($uninstall) + @($browsers.Values | ForEach-Object { "Software\$_\NativeMessagingHosts\$hostName" })
    foreach ($hive in 'CurrentUser','LocalMachine') {
        foreach ($view in 'Registry32','Registry64') {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            try {
                foreach ($name in $keys) {
                    $key = $base.OpenSubKey($name)
                    if ($null -ne $key) {
                        $key.Dispose()
                        throw "Unexpected Yopo registration at $hive\$name."
                    }
                }
            } finally { $base.Dispose() }
        }
    }
}

function Invoke-YopoInstaller([string]$File, [string[]]$Options) {
    $flags = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-') + $Options
    $process = Start-Process -FilePath $File -ArgumentList $flags -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Installer operation returned $($process.ExitCode)." }
}

function Test-YopoHandshake([string[]]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    foreach ($arg in $Arguments) { $start.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $body = [Text.Encoding]::UTF8.GetBytes('{"action":"hostInfo"}')
        $inputPipe = $process.StandardInput.BaseStream
        $inputPipe.Write([BitConverter]::GetBytes([int]$body.Length), 0, 4)
        $inputPipe.Write($body, 0, $body.Length)
        $inputPipe.Close()
        if (-not $process.WaitForExit(15000) -or $process.ExitCode -ne 0) { throw 'Native Host launch failed.' }
        $reader = [IO.BinaryReader]::new($process.StandardOutput.BaseStream)
        $size = $reader.ReadInt32()
        if ($size -le 0 -or $size -gt 4096) { throw 'Invalid hostInfo frame length.' }
        $bytes = $reader.ReadBytes($size)
        if ($bytes.Length -ne $size) { throw 'Incomplete hostInfo frame.' }
        $result = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
        if (-not $result.ok -or $result.hostVersion -ne $version) { throw 'Unexpected host version.' }
    } finally { $process.Dispose() }
}

function Assert-YopoInstalled([bool]$NewTab) {
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw 'Installed binary differs from release build.' }
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $app 'apps\extension\manifest.json') | ConvertFrom-Json
    if ($manifest.version -ne $version) { throw 'Unexpected preview version.' }
    $key = [Convert]::FromBase64String($manifest.key)
    $prefix = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($key)).Substring(0,32)
    $id = -join ($prefix.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32([string]$_,16)) })
    $origin = "chrome-extension://$id/"
    $firefox = Get-Content -Raw -LiteralPath (Join-Path $app 'apps\firefox-mv3\manifest.json') | ConvertFrom-Json
    $gecko = $firefox.browser_specific_settings.gecko.id
    if ($gecko -cne 'yopo@local.yopo.app' -or $firefox.version -ne $version) { throw 'Unexpected Firefox build.' }
    foreach ($package in $manifest,$firefox) {
        $override = $package.PSObject.Properties['chrome_url_overrides']
        if ($NewTab -and ($null -eq $override -or $override.Value.newtab -cne 'dashboard.html')) {
            throw 'The optional new-tab override was not enabled.'
        }
        if (-not $NewTab -and $null -ne $override) { throw 'Unexpected new-tab override.' }
    }
    foreach ($browser in $browsers.Keys) {
        $path = "Software\$($browsers[$browser])\NativeMessagingHosts\$hostName"
        $entry = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
        if ($null -eq $entry) { throw "Missing $browser registration." }
        try { $file = $entry.GetValue('') } finally { $entry.Dispose() }
        $suffix = if ($browser -eq 'Firefox') { '' } else { ".$browser" }
        $expectedFile = Join-Path $app "native-hosts\$hostName$suffix.json"
        if ($file -ine $expectedFile) { throw "Unexpected $browser manifest location." }
        $native = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
        $resolved = [IO.Path]::GetFullPath($native.path, (Split-Path -Parent $file))
        if ($resolved -ine $exe -or $native.name -cne $hostName -or $native.type -cne 'stdio') {
            throw "Incorrect $browser native executable."
        }
        if ($browser -eq 'Firefox') {
            if (@($native.allowed_extensions).Count -ne 1 -or $native.allowed_extensions[0] -cne $gecko) {
                throw 'Incorrect Firefox allowlist.'
            }
            Test-YopoHandshake -Arguments @($file,$gecko)
        } else {
            if (@($native.allowed_origins).Count -ne 1 -or $native.allowed_origins[0] -cne $origin) {
                throw "Incorrect $browser allowlist."
            }
            Test-YopoHandshake -Arguments @($origin)
        }
    }
}

function Test-YopoLibrary([bool]$Seed) {
    $sessionFile = Join-Path $data 'session.json'
    $server = Start-Process -FilePath $exe -ArgumentList 'serve' -WindowStyle Hidden -PassThru
    try {
        $limit = [DateTime]::UtcNow.AddSeconds(25)
        while (-not (Test-Path -LiteralPath $sessionFile)) {
            if ($server.HasExited -or [DateTime]::UtcNow -gt $limit) { throw 'Test daemon did not start.' }
            Start-Sleep -Milliseconds 100
        }
        $port = (Get-Content -LiteralPath $sessionFile -Raw | ConvertFrom-Json).port
        $base = "http://127.0.0.1:$([int]$port)/api"
        $headers = @{'X-Yopo'='1'}
        if ($Seed) {
            $node = @{id='ci-link';spaceId='work';parentId=$null;type='bookmark';title='CI';url='https://example.test/';sort=1;deletedAt=$null}
            $payload = @{id='ci-seed';clientId='ci';action='apply';changes=@(@{before=$null;after=$node})}
            $reply = Invoke-RestMethod -Uri "$base/command" -Headers $headers -Method Post -ContentType 'application/json' -Body ($payload | ConvertTo-Json -Depth 6) -NoProxy -MaximumRedirection 0
            if (-not $reply.ok) { throw 'Could not write the disposable fixture.' }
        }
        $state = Invoke-RestMethod -Uri "$base/state" -Headers $headers -NoProxy -MaximumRedirection 0
        if (-not $state.ok -or $state.nodes.Count -ne 1 -or $state.nodes[0].id -cne 'ci-link') {
            throw 'Reinstall changed or duplicated a bookmark.'
        }
    } finally {
        if (-not $server.HasExited -and (Test-Path -LiteralPath $sessionFile)) {
            & $exe stop | Out-Null
            if ($LASTEXITCODE -ne 0 -or -not $server.WaitForExit(15000)) { throw 'Could not stop the disposable daemon.' }
        }
        $server.Dispose()
    }
}

if ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $data) -or (Get-Process -Name yopo -ErrorAction SilentlyContinue)) {
    throw 'Existing Yopo installation, data or process found. Refusing installer smoke.'
}
Assert-YopoUnregistered
$env:YOPO_DATA_DIR = $data
$env:YOPO_PORT = '0'
$env:YOPO_TRAY = '0'
Invoke-YopoInstaller -File $setup -Options @('/TASKS=chrome,edge,firefox')
Assert-YopoInstalled -NewTab $false
Test-YopoLibrary -Seed $true
# Reinstall with a narrower selection to confirm previous registrations survive.
Invoke-YopoInstaller -File $setup -Options @('/TASKS=chrome,newtab')
Assert-YopoInstalled -NewTab $true
Invoke-YopoInstaller -File $setup -Options @('/TASKS=chrome')
Assert-YopoInstalled -NewTab $false
Test-YopoLibrary -Seed $false
$database = Join-Path $data 'yopo.db'
$before = (Get-FileHash -LiteralPath $database).Hash
$uninstaller = Join-Path $app 'unins000.exe'
Invoke-YopoInstaller -File $uninstaller -Options @()
Assert-YopoUnregistered
if ((Test-Path -LiteralPath $exe) -or (Get-FileHash -LiteralPath $database).Hash -ne $before) {
    throw 'Uninstall did not preserve the test database or left the program behind.'
}
Write-Output 'Installer, reinstallation, three Native Host handshakes and database retention verified.'
