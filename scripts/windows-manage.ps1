#requires -Version 5.1
# Invoked by the verified bootstrap in a child scope. The only standalone
# action is removing a known staged CLI image after a successful transaction.
param([int]$CleanupPid = 0)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($CleanupPid) {
    function Get-YopoCleanupHash([string]$File) {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($File))).Replace('-', '') }
        finally { $sha.Dispose() }
    }
    if ([IO.Path]::GetFileName($PSScriptRoot) -cnotmatch '^\.yopo-stage-[a-f0-9]{32}$' -or
        [IO.Path]::GetFileName($PSCommandPath) -cne 'old-windows-manage.ps1') { throw 'Invalid cleanup location.' }
    Wait-Process -Id $CleanupPid -Timeout 120 -ErrorAction SilentlyContinue
    $record = Join-Path $PSScriptRoot 'old-receipt.json'
    $image = Join-Path $PSScriptRoot 'old.exe'
    $parent = [IO.Path]::GetDirectoryName($PSScriptRoot)
    foreach ($file in $parent, $PSScriptRoot, $record, $image, $PSCommandPath) {
        if ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Invalid cleanup path.'
        }
    }
    $old = [IO.File]::ReadAllText($record) | ConvertFrom-Json
    if ($old.schema -cne 'yopo-windows-v1' -or $old.exe -ine (Join-Path $parent 'yopo.exe') -or
        (Get-YopoCleanupHash $image) -ine $old.exeSha256 -or
        (Get-YopoCleanupHash $PSCommandPath) -ine $old.managerSha256) { throw 'Invalid cleanup receipt.' }
    [IO.File]::Delete($image)
    [IO.File]::Delete($record)
    [IO.File]::Delete($PSCommandPath)
    [IO.Directory]::Delete($PSScriptRoot)
    if (-not $old.previousSha256 -and [IO.Directory]::GetFileSystemEntries($parent).Count -eq 0) {
        [IO.Directory]::Delete($parent)
    }
    return
}

function Invoke-YopoControl([string]$Operation) {
    $PSNativeCommandUseErrorActionPreference = $false
    & $exe $Operation | Out-Null
    $LASTEXITCODE
}

function Get-YopoProcess {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    foreach ($p in [Diagnostics.Process]::GetProcessesByName('yopo')) {
        if (-not $p.HasExited -and $p.SessionId -eq $session -and
            ($p.Id -ne $CallerPid -or $p.MainModule.FileName -ine $exe)) {
            $p
        }
    }
}

function Assert-YopoStopped {
    if (@(Get-YopoProcess).Count) {
        throw 'Yopo is in use. Finish syncing, pause the extensions and run yopo stop, then retry.'
    }
    $data = if ($env:YOPO_DATA_DIR) { $env:YOPO_DATA_DIR } else { Join-Path $local 'Yopo' }
    $lockPath = Join-Path $data 'daemon.lock'
    if ([IO.File]::Exists($lockPath)) {
        try { [IO.File]::Open($lockPath, 'Open', 'Read', 'None').Dispose() }
        catch { throw 'The Yopo data directory is busy. Run yopo stop and retry.' }
    }
}

# Preserve unexpanded entries, value type and order when editing HKCU\Environment.
function Set-YopoPath($Before, $After) {
    $key = $userHive.OpenSubKey('Environment', $true)
    try {
        if ($key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames') -cne $Before) { throw 'PATH changed. Retry.' }
        if ($null -eq $After) { $key.DeleteValue('Path', $false) }
        else { $key.SetValue('Path', $After, $pathKind) }
    } finally { $key.Dispose() }
}

function Send-YopoPathChange {
    # Notify Explorer so future shells inherit the updated PATH.
    if (-not ('YopoSetup.EnvironmentChange' -as [type])) {
        Add-Type -Namespace YopoSetup -Name EnvironmentChange -MemberDefinition @"
        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
        public static extern System.IntPtr SendMessageTimeout(System.IntPtr hwnd, uint msg, System.IntPtr wParam,
            string lParam, uint flags, uint timeout, out System.IntPtr result);
"@
    }
    $result = [IntPtr]::Zero
    [void][YopoSetup.EnvironmentChange]::SendMessageTimeout([IntPtr]65535, 26, [IntPtr]::Zero, 'Environment', 2, 500, [ref]$result)
}

function Move-YopoFile([string]$From, [string]$To) {
    [IO.File]::Move($From, $To)
    $moves.Push(@($From, $To))
}

function Remove-YopoEmptyDirectory([string]$Dir) {
    if ([IO.Directory]::Exists($Dir) -and [IO.Directory]::GetFileSystemEntries($Dir).Count -eq 0) {
        [IO.Directory]::Delete($Dir)
    }
}

function Remove-YopoStage {
    # No recursive removal: only files created or moved into this transaction.
    $oldExe = Join-Path $stage 'old.exe'
    $defer = $CallerPid -and [IO.File]::Exists($oldExe)
    foreach ($name in $metadata) {
        [IO.File]::Delete((Join-Path $stage $name))
        if ($defer -and $name -in 'windows-manage.ps1','receipt.json') { continue }
        [IO.File]::Delete((Join-Path $stage "old-$name"))
    }
    [IO.File]::Delete((Join-Path $stage 'yopo.exe'))
    if ($defer) {
        # Windows allows renaming the CLI's running image, but it can't be
        # deleted until the synchronous caller exits. No interpolated code.
        $managerPath = Join-Path $stage 'old-windows-manage.ps1'
        $powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Start-Process -FilePath $powershellExe -WindowStyle Hidden -ArgumentList @(
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
            '-File', ('"' + $managerPath + '"'), '-CleanupPid', $CallerPid
        )
    } else {
        [IO.File]::Delete($oldExe)
        Remove-YopoEmptyDirectory $stage
        if ($cleanupDir) { Remove-YopoEmptyDirectory $cleanupDir }
    }
}

$mutex = [Threading.Mutex]::new($false, 'Local\Yopo.Windows.Setup')
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another Yopo setup is running.' }
    $preview = $userHive.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall\Yopo.Windows.Preview_is1')
    if ($preview) {
        $preview.Dispose()
        throw 'The Yopo preview installer owns this installation. Use Windows Installed Apps first. Your data will be retained.'
    }
    $roots = @()
    if ($rootHint -ine $defaultDir) { $roots += $rootHint }
    if (Test-Path -LiteralPath (Join-Path $defaultDir 'yopo.exe')) { $roots += $defaultDir }
    foreach ($app in Get-Command yopo.exe -CommandType Application -All -ErrorAction SilentlyContinue) {
        $roots += [IO.Path]::GetDirectoryName($app.Source)
    }
    if ($removing) {
        # Uninstall is entirely offline and never executes a hand-installed helper.
        if (-not $roots.Count) { throw 'No managed Yopo installation found. Manual files were left untouched.' }
        $receipt = Read-YopoReceipt $roots[0]
        if (-not $receipt) { throw 'No Yopo install receipt. Manual files were left untouched.' }
        $registrar = [IO.File]::ReadAllText((Join-Path $roots[0] '.yopo-install\register-host.ps1'), $utf8)
    } else { $registrar = $utf8.GetString($package['register-host.ps1']) }
    $register = [scriptblock]::Create($registrar)
    $hosts = @(foreach ($browser in $browsers) { & $register -Browser $browser -Store -Inspect })
    foreach ($item in $hosts) {
        if ($item.Path) {
            Assert-YopoPath $item.Path
            if ([IO.Path]::GetFileName($item.Path) -ine 'yopo.exe') { throw "Unexpected registered executable: $($item.Path)" }
            $roots += [IO.Path]::GetDirectoryName($item.Path)
        }
    }
    $roots = @($roots | Select-Object -Unique)
    if (@($roots | Where-Object { $_ -ine $roots[0] }).Count) {
        throw "Multiple Yopo locations. Resolve the conflict before retrying: $($roots -join ', ')"
    }
    $dir = if ($roots.Count) { $roots[0] } else { $defaultDir }
    if ($dir.Contains(';') -or $dir.Length -le 3) { throw "Invalid install directory: $dir" }
    $exe = Join-Path $dir 'yopo.exe'
    $state = Join-Path $dir '.yopo-install'
    $previous = Join-Path $state 'previous.exe'
    Assert-YopoPath $exe
    Assert-YopoPath $state
    $receipt = Read-YopoReceipt $dir
    if ($Action -ne 'install' -and -not $receipt) { throw 'Manual installation. Run the Yopo installer first.' }
    $manual = -not $receipt -and [IO.File]::Exists($exe)
    $previousHash = $null
    $owned = @()
    $pathAdded = $false
    if ($receipt) {
        if (-not $removing -and ($package.Sequence -lt [long]$receipt.sequence -or
            ($package.Sequence -eq [long]$receipt.sequence -and $package.Hash -cne $receipt.archiveSha256))) {
            throw 'Refusing an older or conflicting Yopo release.'
        }
        $previousHash = $receipt.previousSha256
        $owned = @($receipt.stores)
        $pathAdded = $receipt.pathAdded
    } elseif ($manual) {
        # A matching filename alone is insufficient. Require a validated host
        # registration and the legacy Yopo CLI and daemon markers. Never run it.
        $original = [IO.File]::ReadAllBytes($exe)
        $image = [Text.Encoding]::ASCII.GetString($original)
        if (-not @($hosts | Where-Object { $_.Path -ieq $exe }).Count -or
            -not $image.Contains('yopo [open|serve|native|status|stop') -or -not $image.Contains('daemon.lock')) {
            throw "Cannot identify an existing Yopo installation at $exe. Files were left untouched."
        }
        $previousHash = Get-YopoHash $original
    } elseif ($roots.Count -or ([IO.Directory]::Exists($dir) -and [IO.Directory]::GetFileSystemEntries($dir).Count)) {
        throw "Missing registered executable or occupied directory: $dir"
    }

    $changes = @()
    foreach ($item in $hosts) {
        if ($removing) {
            if (-not $previousHash -and ($item.HasDevelopmentId -or ($item.StoreRegistered -and $item.Browser -notin $owned))) {
                throw 'Another registration still needs this executable. Disconnect it before uninstalling.'
            }
            if ($item.StoreRegistered -and $item.Browser -in $owned) { $changes += $item.Browser }
        } elseif (-not $item.StoreRegistered) {
            $changes += $item.Browser
            if ($item.Browser -notin $owned) { $owned += $item.Browser }
        }
    }

    $envKey = $userHive.OpenSubKey('Environment')
    try {
        $before = $envKey.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
        $pathKind = if ($null -eq $before) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $envKey.GetValueKind('Path') }
    } finally { $envKey.Dispose() }
    $after = $before
    $parts = @(([string]$before).Split(';'))
    if ($removing) {
        if ($pathAdded -and @($parts | Where-Object { $_ -ceq $dir }).Count -eq 1) {
            $after = ($parts | Where-Object { $_ -cne $dir }) -join ';'
        }
    } elseif (-not @($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_.Trim('"')).TrimEnd('\') -ieq $dir }).Count) {
        $after = if ($before) { "$before;$dir" } else { $dir }
        if ($after.Length -gt 32766) { throw 'User PATH is too long.' }
        $pathAdded = $true
    }
    $same = $receipt -and -not $removing -and $package.Hash -ceq $receipt.archiveSha256
    if ($same -and -not $changes.Count -and $after -ceq $before -and $package.Sequence -eq $receipt.sequence) {
        if ($dir -notin $env:Path.Split(';')) { $env:Path += ";$dir" }
        Write-Output "Yopo $($package.Version) is already installed at $exe."
        return
    }
    $resume = $false
    $starting = $false
    $open = $Action -eq 'install' -and -not $receipt -and -not $manual -and -not $NoOpen
    $stage = Join-Path $dir ('.yopo-stage-' + [guid]::NewGuid().ToString('N'))
    $moves = [Collections.Stack]::new()
    $metadata = 'install.ps1', 'windows-manage.ps1', 'register-host.ps1', 'receipt.json'
    $changed = @()
    $pathChanged = $false
    $cleanupDir = ''
    $newDir = -not [IO.Directory]::Exists($dir)
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        if (-not $removing) {
            [void][IO.Directory]::CreateDirectory($state)
            $next = [ordered]@{
                schema = $schema
                version = $package.Version
                build = $package.Build
                sequence = $package.Sequence
                archiveSha256 = $package.Hash
                exe = $exe
                exeSha256 = Get-YopoHash $package['yopo.exe']
                installerSha256 = Get-YopoHash $package['install.ps1']
                managerSha256 = Get-YopoHash $package['windows-manage.ps1']
                registrarSha256 = Get-YopoHash $package['register-host.ps1']
                previousSha256 = $previousHash
                pathAdded = $pathAdded
                stores = $owned
            }
            $package['receipt.json'] = $utf8.GetBytes(($next | ConvertTo-Json))
            foreach ($name in $metadata) { [IO.File]::WriteAllBytes((Join-Path $stage $name), $package[$name]) }
            if (-not $same) { [IO.File]::WriteAllBytes((Join-Path $stage 'yopo.exe'), $package['yopo.exe']) }
        }

        if (-not $same) {
            $running = @(Get-YopoProcess)
            if ($receipt -and $running.Count -eq 1 -and $running[0].MainModule.FileName -ieq $exe -and
                (Invoke-YopoControl status) -eq 0) {
                # The CLI checks the lock, recorded executable, session and protocol.
                # Never signal an unverified process or a manual installation.
                if ((Invoke-YopoControl stop) -ne 0) { throw 'Unable to stop Yopo safely. Retry later.' }
                $resume = $true
                [void]$running[0].WaitForExit(5000)
            }
            Assert-YopoStopped
        }
        if ($manual) { Move-YopoFile $exe $previous }
        elseif ($receipt -and -not $same) { Move-YopoFile $exe (Join-Path $stage 'old.exe') }
        if ($removing) {
            if ($previousHash) { Move-YopoFile $previous $exe } else { $cleanupDir = $dir }
        } elseif (-not $same) { Move-YopoFile (Join-Path $stage 'yopo.exe') $exe }
        foreach ($browser in $changes) {
            if ($removing) { & $register -Browser $browser -Store -Unregister }
            else { & $register -Browser $browser -Store -Executable $exe }
            $changed += $browser
        }
        if ($after -cne $before) {
            Set-YopoPath $before $after
            $pathChanged = $true
        }
        foreach ($name in $metadata) {
            $file = Join-Path $state $name
            if ($receipt) { Move-YopoFile $file (Join-Path $stage "old-$name") }
            if (-not $removing) { Move-YopoFile (Join-Path $stage $name) $file }
        }
        if (-not $same -and -not $removing) {
            if ((Invoke-YopoControl --version) -ne 0) { throw 'The new Yopo executable failed to run.' }
            if ($resume -or $open) {
                $starting = $true
                if ((Invoke-YopoControl start) -ne 0 -or (Invoke-YopoControl status) -ne 0) {
                    throw 'Yopo startup check failed. Restoring the previous installation.'
                }
            }
        }
    } catch {
        $reason = $_
        if ($starting) {
            # stop refuses a foreign session and is a no-op for an absent daemon.
            try { [void](Invoke-YopoControl stop) } catch { Write-Warning $_ }
        }
        # Restore the executable before re-registering any removed IDs.
        while ($moves.Count) {
            $step = $moves.Pop()
            [IO.File]::Move($step[1], $step[0])
        }
        foreach ($browser in $changed) {
            if ($removing) { & $register -Browser $browser -Store -Executable $exe }
            else { & $register -Browser $browser -Store -Unregister }
        }
        if ($pathChanged) { Set-YopoPath $after $before }
        if ($resume -and (Invoke-YopoControl start) -ne 0) { Write-Warning 'Run yopo start to restore the previous service.' }
        if (-not $receipt) { Remove-YopoEmptyDirectory $state }
        $cleanupDir = if ($newDir) { $dir } else { '' }
        Remove-YopoStage
        throw $reason
    }
    if ($removing) { Remove-YopoEmptyDirectory $state }
    try { Remove-YopoStage } catch { Write-Warning "Setup completed. Could not remove staging directory: $stage" }
    if ($pathChanged) {
        try { Send-YopoPathChange } catch { Write-Warning 'Sign out and back in to refresh PATH.' }
    }
    if ($removing) {
        if ($pathAdded) { $env:Path = ($env:Path.Split(';') | Where-Object { $_ -cne $dir }) -join ';' }
        Write-Output 'Yopo uninstalled. Existing manual files, bookmarks, settings and browser extensions were retained.'
        return
    }
    if ($dir -notin $env:Path.Split(';')) { $env:Path += ";$dir" }
    Write-Output "Yopo $($package.Version) installed at $exe. Use yopo update or yopo uninstall."
    if ($open) {
        & $exe open
        if ($LASTEXITCODE) { Write-Warning 'Yopo is installed. Run yopo open to retry opening the dashboard.' }
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
