# Targeted Windows UIAutomation helper for PC Use.
# Invoked via: powershell.exe -NoProfile -NonInteractive -File native/input-win.ps1
# Protocol: single UTF-8 JSON object on stdin, single UTF-8 JSON object on stdout.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$MAX_STDIN_CHARS = 65536
$MAX_APPS = 100
$MAX_INSTALLED = 500
$MAX_DEPTH = 12
$MAX_VISITED = 1500
$MAX_ELEMENTS = 200
$MAX_TEXT_LEN = 1024
$MAX_NAME_LEN = 256
$HEX64_PATTERN = '^[0-9a-f]{64}$'

function Write-JsonResult {
    param([Parameter(Mandatory = $true)]$Payload)
    $json = $Payload | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($json)
}

function Fail-Closed {
    param([string]$Message)
    if ([string]::IsNullOrWhiteSpace($Message)) {
        $Message = 'Targeted UIAutomation action failed.'
    }
    Write-JsonResult ([ordered]@{ error = $Message })
    exit 1
}

function Limit-Text {
    param(
        [string]$Value,
        [int]$MaxLen = $MAX_NAME_LEN
    )
    if ($null -eq $Value) {
        return ''
    }
    $clean = $Value.Trim()
    if ($clean.Length -gt $MaxLen) {
        return $clean.Substring(0, $MaxLen)
    }
    return $clean
}

function Get-Sha256Hex {
    param([Parameter(Mandatory = $true)][string]$InputText)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $utf8.GetBytes($InputText)
        $hash = $sha.ComputeHash($bytes)
        return ([BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant())
    } finally {
        $sha.Dispose()
    }
}

function Get-ProcessIdentity {
    param([int]$ProcId)
    if ($ProcId -le 0 -or $ProcId -eq $PID) {
        return $null
    }
    $proc = $null
    try {
        $proc = [System.Diagnostics.Process]::GetProcessById($ProcId)
        if ($proc.HasExited) {
            return $null
        }
        $startTicks = $proc.StartTime.ToUniversalTime().Ticks
        $exePath = $proc.MainModule.FileName
        if ([string]::IsNullOrWhiteSpace($exePath)) {
            return $null
        }
        $exeNorm = $exePath.ToLowerInvariant()
        $id = Get-Sha256Hex ("$ProcId|$startTicks|$exeNorm")
        return [ordered]@{
            id         = $id
            pid        = [int]$ProcId
            startTicks = $startTicks
            exe        = $exeNorm
            procName   = Limit-Text $proc.ProcessName
        }
    } catch {
        return $null
    } finally {
        if ($null -ne $proc) {
            $proc.Dispose()
        }
    }
}

function Test-ProcessMatches {
    param([Parameter(Mandatory = $true)]$Identity)
    $current = Get-ProcessIdentity -ProcId ([int]$Identity.pid)
    if ($null -eq $current) {
        return $false
    }
    return ($current.id -ceq $Identity.id)
}

function Get-VisibleTopWindows {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $found = $root.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition
    )
    $windows = New-Object System.Collections.ArrayList
    $count = [Math]::Min($found.Count, $MAX_VISITED)
    for ($i = 0; $i -lt $count; $i++) {
        try {
            $win = $found.Item($i)
            $cur = $win.Current
            if ($cur.ProcessId -le 0 -or $cur.IsOffscreen) {
                continue
            }
            $rect = $cur.BoundingRectangle
            if ([double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width) -or $rect.Width -le 0 -or $rect.Height -le 0) {
                continue
            }
            [void]$windows.Add($win)
        } catch {
            continue
        }
    }
    return $windows
}

function Invoke-ListAction {
    $apps = New-Object System.Collections.ArrayList
    $seenPids = New-Object 'System.Collections.Generic.HashSet[int]'
    $windows = Get-VisibleTopWindows

    foreach ($win in $windows) {
        if ($apps.Count -ge $MAX_APPS) {
            break
        }
        try {
            $procId = [int]$win.Current.ProcessId
            if (-not $seenPids.Add($procId)) {
                continue
            }
            $ident = Get-ProcessIdentity -ProcId $procId
            if ($null -eq $ident) {
                continue
            }
            $name = $ident.procName
            if ($name.Length -eq 0) {
                continue
            }
            [void]$apps.Add([ordered]@{
                id   = $ident.id
                name = $name
                pid  = $ident.pid
            })
        } catch {
            continue
        }
    }

    $installed = New-Object System.Collections.ArrayList
    $startAppsCmd = Get-Command -Name 'Get-StartApps' -ErrorAction SilentlyContinue
    if ($null -ne $startAppsCmd) {
        try {
            $seenNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
            $rawApps = Get-StartApps | Sort-Object -Property Name
            foreach ($entry in $rawApps) {
                if ($installed.Count -ge $MAX_INSTALLED) {
                    break
                }
                $appName = Limit-Text ([string]$entry.Name)
                if ($appName.Length -gt 0 -and $seenNames.Add($appName)) {
                    [void]$installed.Add($appName)
                }
            }
        } catch {
            # Keep installed empty when Get-StartApps is unavailable in the current session.
        }
    }

    return [ordered]@{
        apps      = [object[]]@($apps)
        installed = [object[]]@($installed)
    }
}

function Find-TargetApp {
    param([string]$AppId)
    if ([string]::IsNullOrWhiteSpace($AppId) -or ($AppId -cnotmatch $HEX64_PATTERN)) {
        Fail-Closed 'Invalid appId: expected 64-character lowercase SHA-256 hex.'
    }
    $windows = Get-VisibleTopWindows
    $matchedIdentity = $null
    $matchedWindows = New-Object System.Collections.ArrayList
    $checkedPids = @{}

    foreach ($win in $windows) {
        try {
            $procId = [int]$win.Current.ProcessId
            if (-not $checkedPids.ContainsKey($procId)) {
                $checkedPids[$procId] = Get-ProcessIdentity -ProcId $procId
            }
            $ident = $checkedPids[$procId]
            if ($null -ne $ident -and ($ident.id -ceq $AppId)) {
                $matchedIdentity = $ident
                [void]$matchedWindows.Add($win)
            }
        } catch {
            continue
        }
    }

    if ($null -eq $matchedIdentity -or $matchedWindows.Count -eq 0) {
        Fail-Closed 'Target application not found or stale.'
    }

    return @{
        identity = $matchedIdentity
        windows  = $matchedWindows
    }
}

function Get-ElementRole {
    param($Element)
    try {
        $prog = [string]$Element.Current.ControlType.ProgrammaticName
        if ($prog.StartsWith('ControlType.')) {
            return $prog.Substring(12).ToLowerInvariant()
        }
        if ($prog.Length -gt 0) {
            return $prog.ToLowerInvariant()
        }
    } catch {
        # Fall through to unknown role.
    }
    return 'unknown'
}

function Get-ElementId {
    param(
        [string]$AppId,
        $Element,
        [string]$Role,
        [string]$Name
    )
    try {
        $rt = $Element.GetRuntimeId()
        if ($null -eq $rt -or $rt.Length -eq 0) {
            return $null
        }
        $rtStr = ($rt -join '.')
        return Get-Sha256Hex ("$AppId|$rtStr|$Role|$Name")
    } catch {
        return $null
    }
}

function Walk-TargetElements {
    param(
        [Parameter(Mandatory = $true)]$Target,
        [string]$FindElementId = ''
    )
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $elements = New-Object System.Collections.ArrayList
    $visited = 0
    $appId = $Target.identity.id
    $targetPid = [int]$Target.identity.pid

    for ($i = $Target.windows.Count - 1; $i -ge 0; $i--) {
        $stack.Push(@{ el = $Target.windows[$i]; depth = 0 })
    }

    while ($stack.Count -gt 0 -and $visited -lt $MAX_VISITED) {
        if ([string]::IsNullOrEmpty($FindElementId) -and $elements.Count -ge $MAX_ELEMENTS) {
            break
        }
        $frame = $stack.Pop()
        $el = $frame.el
        $depth = [int]$frame.depth
        $visited++

        try {
            $cur = $el.Current
            if ([int]$cur.ProcessId -ne $targetPid) {
                continue
            }
            # Never inspect, expose, or target password fields.
            if ($cur.IsPassword) {
                continue
            }
            if ($cur.IsOffscreen) {
                continue
            }

            $inv = $null
            $val = $null
            $hasInvoke = $el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)
            $hasValue = $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$val)
            $clickable = [bool]($cur.IsEnabled -and $hasInvoke)
            $editable = [bool]($cur.IsEnabled -and $hasValue -and (-not $val.Current.IsReadOnly))

            if ($clickable -or $editable) {
                $role = Get-ElementRole -Element $el
                $name = Limit-Text ([string]$cur.Name)
                $elId = Get-ElementId -AppId $appId -Element $el -Role $role -Name $name
                if ($null -ne $elId) {
                    if (-not [string]::IsNullOrEmpty($FindElementId)) {
                        if ($elId -ceq $FindElementId) {
                            return $el
                        }
                    } else {
                        [void]$elements.Add([ordered]@{
                            id        = $elId
                            role      = $role
                            name      = $name
                            clickable = $clickable
                            editable  = $editable
                        })
                    }
                }
            }

            if ($depth -lt $MAX_DEPTH) {
                $children = New-Object System.Collections.ArrayList
                $child = $walker.GetFirstChild($el)
                $childCount = 0
                while ($null -ne $child -and $childCount -lt $MAX_ELEMENTS) {
                    [void]$children.Add($child)
                    $childCount++
                    $child = $walker.GetNextSibling($child)
                }
                for ($j = $children.Count - 1; $j -ge 0; $j--) {
                    $stack.Push(@{ el = $children[$j]; depth = ($depth + 1) })
                }
            }
        } catch {
            continue
        }
    }

    if (-not [string]::IsNullOrEmpty($FindElementId)) {
        return $null
    }
    return $elements
}

function Invoke-InspectAction {
    param([string]$AppId)
    $target = Find-TargetApp -AppId $AppId
    $elements = Walk-TargetElements -Target $target
    return [ordered]@{
        elements = [object[]]@($elements)
    }
}

function Invoke-DispatchAction {
    param(
        [string]$Action,
        [string]$AppId,
        [string]$ElementId,
        $Text
    )
    if ([string]::IsNullOrWhiteSpace($ElementId) -or ($ElementId -cnotmatch $HEX64_PATTERN)) {
        Fail-Closed 'Invalid elementId: expected 64-character lowercase SHA-256 hex.'
    }
    if ($Action -ceq 'type') {
        if ($null -eq $Text -or -not ($Text -is [string])) {
            Fail-Closed 'Invalid text: expected string.'
        }
        if ($Text.Length -gt $MAX_TEXT_LEN) {
            Fail-Closed "Invalid text: exceeds maximum length of $MAX_TEXT_LEN characters."
        }
        if ($Text -match '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]') {
            Fail-Closed 'Invalid text: control characters are not allowed.'
        }
    }

    $target = Find-TargetApp -AppId $AppId
    $el = Walk-TargetElements -Target $target -FindElementId $ElementId
    if ($null -eq $el) {
        Fail-Closed 'Target element not found or stale.'
    }

    $cur = $el.Current
    if ($cur.IsPassword) {
        Fail-Closed 'Password fields are not accessible.'
    }
    if (-not $cur.IsEnabled) {
        Fail-Closed 'Target element is disabled.'
    }
    if ([int]$cur.ProcessId -ne [int]$target.identity.pid -or -not (Test-ProcessMatches -Identity $target.identity)) {
        Fail-Closed 'Target application changed or exited before dispatch.'
    }

    if ($Action -ceq 'click') {
        $inv = $null
        if (-not $el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
            Fail-Closed 'Target element does not support InvokePattern.'
        }
        $inv.Invoke()
        return [ordered]@{ ok = $true }
    }

    if ($Action -ceq 'type') {
        $val = $null
        if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$val)) {
            Fail-Closed 'Target element does not support ValuePattern.'
        }
        if ($val.Current.IsReadOnly) {
            Fail-Closed 'Target element is read-only.'
        }
        $val.SetValue($Text)
        return [ordered]@{ ok = $true }
    }

    Fail-Closed 'Unsupported action.'
}

try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
    $buf = New-Object 'char[]' ($MAX_STDIN_CHARS + 1)
    $totalRead = 0
    while ($totalRead -lt $buf.Length) {
        $n = $reader.Read($buf, $totalRead, $buf.Length - $totalRead)
        if ($n -le 0) { break }
        $totalRead += $n
    }
    if ($totalRead -gt $MAX_STDIN_CHARS) {
        Fail-Closed 'Request exceeds maximum allowed size.'
    }
    $rawInput = New-Object System.String($buf, 0, $totalRead)
    if ([string]::IsNullOrWhiteSpace($rawInput)) {
        Fail-Closed 'Empty request on stdin.'
    }

    $req = $null
    try {
        $req = $rawInput | ConvertFrom-Json
    } catch {
        Fail-Closed 'Malformed JSON request.'
    }
    if ($null -eq $req -or -not ($req.PSObject.Properties.Name -contains 'action')) {
        Fail-Closed 'Missing action field.'
    }

    $action = [string]$req.action
    switch -CaseSensitive ($action) {
        'list' {
            $res = Invoke-ListAction
            Write-JsonResult $res
            exit 0
        }
        'inspect' {
            $appId = if ($req.PSObject.Properties.Name -contains 'appId') { [string]$req.appId } else { '' }
            $res = Invoke-InspectAction -AppId $appId
            Write-JsonResult $res
            exit 0
        }
        'click' {
            $appId = if ($req.PSObject.Properties.Name -contains 'appId') { [string]$req.appId } else { '' }
            $elementId = if ($req.PSObject.Properties.Name -contains 'elementId') { [string]$req.elementId } else { '' }
            $res = Invoke-DispatchAction -Action 'click' -AppId $appId -ElementId $elementId -Text $null
            Write-JsonResult $res
            exit 0
        }
        'type' {
            $appId = if ($req.PSObject.Properties.Name -contains 'appId') { [string]$req.appId } else { '' }
            $elementId = if ($req.PSObject.Properties.Name -contains 'elementId') { [string]$req.elementId } else { '' }
            $text = if ($req.PSObject.Properties.Name -contains 'text') { $req.text } else { $null }
            $res = Invoke-DispatchAction -Action 'type' -AppId $appId -ElementId $elementId -Text $text
            Write-JsonResult $res
            exit 0
        }
        default {
            Fail-Closed "Unknown action: $action"
        }
    }
} catch {
    $msg = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { 'Unexpected UIAutomation error.' }
    Fail-Closed (Limit-Text $msg 512)
}
