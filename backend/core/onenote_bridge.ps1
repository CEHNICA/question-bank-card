<#
  on.ps1 - OneNote COM core (ASCII-only source on purpose).

  Why PowerShell: OneNote.Application is exposed through the .NET PIA
  (Microsoft.Office.Interop.OneNote). Only a .NET host can bind it, so
  python late-binding fails with TYPE_E_LIBNOTREGISTERED. PowerShell is a
  .NET host, so it is the COM bridge. All Chinese/Unicode payloads travel
  through JSON files, never through this source file, to dodge the
  PS 5.1 ANSI-decoding trap on .ps1 files.

  Protocol:
    powershell -NoProfile -ExecutionPolicy Bypass -File on.ps1 <req.json> <resp.json>

  Request  JSON: { "op": "<name>", "params": { ... } }
  Response JSON: { "ok": true,  "data": <any> }
                 { "ok": false, "error": "<message>" }
#>
param(
  [Parameter(Mandatory = $true)][string]$Request,
  [Parameter(Mandatory = $true)][string]$Response
)

$ErrorActionPreference = 'Stop'
$UTF8NoBom = New-Object System.Text.UTF8Encoding($false)

function Read-JsonFile([string]$p) {
  $raw = [IO.File]::ReadAllText($p, [Text.Encoding]::UTF8)
  return ($raw | ConvertFrom-Json)
}

function Write-JsonFile([string]$p, $obj) {
  $json = $obj | ConvertTo-Json -Depth 24 -Compress
  [IO.File]::WriteAllText($p, $json, $UTF8NoBom)
}

# ---------- COM scope constants ----------
# HierarchyScope : hsSelf=0 hsChildren=1 hsNotebooks=2 hsSections=3 hsPages=4
# MsoPublishScope: psUnknown=0 psPDF=1 psXPS=2 psOnePkg=3 psOne=4 psHTML=5 psMht=6 psEML=7 psFeeds=8 psRDF=9
$HS_NOTEBOOKS = 2
$HS_SECTIONS  = 3
$HS_PAGES     = 4

function Init-OneNoteNative {
  if ('TiYouJuOneNote.Native' -as [type]) { return }
  try {
    Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace TiYouJuOneNote {
  public static class Native {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLengthW(IntPtr hWnd);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    private static IntPtr FindOneNoteWindow(bool frameOnly) {
      var pids = new HashSet<uint>();
      foreach (var p in Process.GetProcessesByName("ONENOTE")) {
        try { pids.Add((uint)p.Id); } catch {}
      }
      foreach (var p in Process.GetProcessesByName("OneNote")) {
        try { pids.Add((uint)p.Id); } catch {}
      }
      if (pids.Count == 0) return IntPtr.Zero;

      IntPtr frame = IntPtr.Zero;
      IntPtr anyVisible = IntPtr.Zero;
      EnumWindows((hWnd, lParam) => {
        uint pid = 0;
        GetWindowThreadProcessId(hWnd, out pid);
        if (!pids.Contains(pid)) return true;
        if (!IsWindowVisible(hWnd)) return true;
        var sb = new StringBuilder(128);
        GetClassNameW(hWnd, sb, sb.Capacity);
        if (sb.ToString() == "Framework::CFrame") {
          frame = hWnd;
          return false;
        }
        // The first-run / sign-in / recovery window is not Framework::CFrame,
        // but it still means OneNote is alive and should not be killed.
        if (!frameOnly && anyVisible == IntPtr.Zero && GetWindowTextLengthW(hWnd) > 0) {
          anyVisible = hWnd;
        }
        return true;
      }, IntPtr.Zero);
      return frame != IntPtr.Zero ? frame : anyVisible;
    }

    public static IntPtr FindOneNoteFrameWindow() {
      return FindOneNoteWindow(true);
    }

    public static IntPtr FindOneNoteVisibleWindow() {
      return FindOneNoteWindow(false);
    }
  }
}
"@ -ErrorAction SilentlyContinue
  } catch {}
}

function Reset-OneNoteCrashFlags {
  $regPath = 'HKCU:\Software\Microsoft\Office\16.0\OneNote\General'
  if (Test-Path $regPath) {
    Set-ItemProperty -Path $regPath -Name 'ConsecutiveBootCrashes' -Value 0 -Type DWord -ErrorAction SilentlyContinue
    Set-ItemProperty -Path $regPath -Name 'ConsecutiveEarlyCrashes' -Value 0 -Type DWord -ErrorAction SilentlyContinue
  }
}

function Get-OneNoteFrameHwnd {
  Init-OneNoteNative
  try {
    return [TiYouJuOneNote.Native]::FindOneNoteFrameWindow()
  } catch {
    return [IntPtr]::Zero
  }
}

function Get-OneNoteWindowHwnd {
  Init-OneNoteNative
  try {
    return [TiYouJuOneNote.Native]::FindOneNoteVisibleWindow()
  } catch {
    return [IntPtr]::Zero
  }
}

function Has-VisibleOneNoteFrame {
  return ((Get-OneNoteFrameHwnd) -ne [IntPtr]::Zero)
}

function Has-VisibleOneNoteWindow {
  return ((Get-OneNoteWindowHwnd) -ne [IntPtr]::Zero)
}

function Get-OneNoteExecutable {
  $running = @(Get-Process -Name 'ONENOTE','OneNote' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path } |
    Select-Object -First 1)
  if ($running -and (Test-Path -LiteralPath $running[0].Path)) {
    return $running[0].Path
  }
  try {
    $cmd = (Get-Item 'Registry::HKEY_CLASSES_ROOT\onenote\shell\open\command' -ErrorAction SilentlyContinue).GetValue('')
    if ($cmd -match '"([^"]+ONENOTE\.EXE)"' -and (Test-Path -LiteralPath $Matches[1])) {
      return $Matches[1]
    }
  } catch {}
  foreach ($candidate in @(
    'C:\Program Files\Microsoft Office\Root\Office16\ONENOTE.EXE',
    'C:\Program Files (x86)\Microsoft Office\Root\Office16\ONENOTE.EXE',
    'C:\Program Files\Microsoft Office\Office16\ONENOTE.EXE'
  )) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return $null
}

function Clear-StaleHeadlessOneNote {
  param([int]$GraceSeconds = 60)
  # Never kill anything if OneNote already has a visible window.  A first-run
  # or sign-in window is not Framework::CFrame but it is still the real app.
  if (Has-VisibleOneNoteWindow) { return }
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name='ONENOTE.EXE'" -ErrorAction SilentlyContinue
    $killed = $false
    foreach ($procInfo in $procs) {
      $p = Get-Process -Id $procInfo.ProcessId -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      $isHyperlink = ($procInfo.CommandLine -like '*/hyperlink*')
      $ageSeconds = 0
      try { $ageSeconds = ((Get-Date) - $p.StartTime).TotalSeconds } catch { $ageSeconds = 0 }
      $hasWindow = $false
      try { $hasWindow = ($p.MainWindowHandle -ne [IntPtr]::Zero) } catch {}
      # Kill /hyperlink helpers quickly: they are the headless processes that
      # hold the single-instance lock.  A normal OneNote may spend a while on
      # first-run, antivirus scanning or a roaming profile; only clear it after
      # a long grace period so we do not kill the app while it is booting.
      $staleHyperlink = ($isHyperlink -and $ageSeconds -gt 5)
      $stuckHeadless = (-not $hasWindow -and $ageSeconds -gt $GraceSeconds)
      if ($staleHyperlink -or $stuckHeadless) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        try { [void]$p.WaitForExit(2000) } catch {}
        $killed = $true
      }
    }
    if ($killed) { Start-Sleep -Milliseconds 300 }
  } catch {}
  Reset-OneNoteCrashFlags
}

function Ensure-OneNoteWindow {
  param(
    [int]$TimeoutSeconds = 12,
    [switch]$Silent
  )
  Reset-OneNoteCrashFlags
  if (Has-VisibleOneNoteWindow) { return $true }
  Clear-StaleHeadlessOneNote
  if (Has-VisibleOneNoteWindow) { return $true }

  $exe = Get-OneNoteExecutable
  if (-not $exe) { return $false }
  Reset-OneNoteCrashFlags
  $prevFg = [IntPtr]::Zero
  if ($Silent) {
    try { $prevFg = [TiYouJuOneNote.Native]::GetForegroundWindow() } catch { $prevFg = [IntPtr]::Zero }
  }
  try {
    if ($Silent) {
      Start-Process -FilePath $exe -WindowStyle Minimized | Out-Null
    } else {
      Start-Process -FilePath $exe | Out-Null
    }
  } catch {
    return $false
  }
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $ready = $false
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    if (Has-VisibleOneNoteWindow) {
      $ready = $true
      break
    }
  }
  if ($Silent -and $prevFg -ne [IntPtr]::Zero) {
    try {
      $curFg = [TiYouJuOneNote.Native]::GetForegroundWindow()
      if ($curFg -ne $prevFg) {
        [void][TiYouJuOneNote.Native]::SetForegroundWindow($prevFg)
      }
    } catch {}
  }
  if ($ready) { return $true }
  return (Has-VisibleOneNoteWindow)
}

function Get-OneNote {
  param([switch]$Quick)
  # Fast path first: New-Object succeeds in ~5ms when OneNote COM is healthy,
  # avoiding an expensive WMI Win32_Process scan on every bridge call.
  try { return New-Object -ComObject OneNote.Application }
  catch {
    try { return New-Object -ComObject ONENOTE.Application }
    catch {
      if ($Quick) { throw }
    }
  }

  Reset-OneNoteCrashFlags
  Clear-StaleHeadlessOneNote

  try { return New-Object -ComObject OneNote.Application }
  catch { return New-Object -ComObject ONENOTE.Application }
}

function Get-OneNoteReady {
  param([int]$Attempts = 8)
  $lastError = $null
  for ($attempt = 0; $attempt -lt $Attempts; $attempt++) {
    try {
      return Get-OneNote
    } catch {
      $lastError = $_
      if ($attempt -lt ($Attempts - 1)) {
        Start-Sleep -Milliseconds 500
      }
    }
  }
  throw $lastError
}

function Show-OneNoteForeground {
  param([switch]$Maximize)
  # NavigateTo alone often only flashes the taskbar: the bridge process has no
  # foreground rights. Restore/Maximize + AttachThreadInput + SetForegroundWindow.
  $hwnd = Get-OneNoteWindowHwnd
  if ($hwnd -eq [IntPtr]::Zero) {
    $targets = @(Get-Process -Name 'ONENOTE','OneNote' -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } |
      Sort-Object StartTime -Descending)
    if ($targets) { $hwnd = $targets[0].MainWindowHandle }
  }
  if ($hwnd -eq [IntPtr]::Zero) { return $false }

  $SW_MAXIMIZE = 3
  $SW_RESTORE = 9
  try {
    if ($Maximize) {
      if ([TiYouJuOneNote.Native]::IsIconic($hwnd) -or -not [TiYouJuOneNote.Native]::IsZoomed($hwnd)) {
        [void][TiYouJuOneNote.Native]::ShowWindowAsync($hwnd, $SW_MAXIMIZE)
        Start-Sleep -Milliseconds 60
      }
    } elseif ([TiYouJuOneNote.Native]::IsIconic($hwnd)) {
      [void][TiYouJuOneNote.Native]::ShowWindowAsync($hwnd, $SW_RESTORE)
      Start-Sleep -Milliseconds 60
    }
    $fg = [TiYouJuOneNote.Native]::GetForegroundWindow()
    $fgPid = [uint32]0
    $fgTid = [TiYouJuOneNote.Native]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    $curTid = [TiYouJuOneNote.Native]::GetCurrentThreadId()
    $attached = $false
    if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
      $attached = [TiYouJuOneNote.Native]::AttachThreadInput($curTid, $fgTid, $true)
    }
    # Fake Alt key: unlocks SetForegroundWindow under Windows focus rules.
    [TiYouJuOneNote.Native]::keybd_event([byte]0x12, [byte]0, [uint32]0, [UIntPtr]::Zero)
    [TiYouJuOneNote.Native]::keybd_event([byte]0x12, [byte]0, [uint32]2, [UIntPtr]::Zero)
    [void][TiYouJuOneNote.Native]::BringWindowToTop($hwnd)
    $ok = [TiYouJuOneNote.Native]::SetForegroundWindow($hwnd)
    if ($attached) { [void][TiYouJuOneNote.Native]::AttachThreadInput($curTid, $fgTid, $false) }
    return [bool]$ok
  } catch {
    return $false
  }
}

function Invoke-OneNoteCom([scriptblock]$Action) {
  $delays = @(160, 320)
  for ($attempt = 0; $attempt -le $delays.Count; $attempt++) {
    try {
      return (& $Action)
    } catch {
      $msg = [string]$_.Exception.Message
      $inner = if ($_.Exception.InnerException) { [string]$_.Exception.InnerException.Message } else { '' }
      $combined = ($msg + ' ' + $inner)
      $isTransient = ($combined -match '0x80010001|0x8001010A|0x800706BA|RPC_E_CALL_REJECTED|RPC_E_SERVERCALL_RETRYLATER')
      if (-not $isTransient -or $attempt -ge $delays.Count) { throw }
      Start-Sleep -Milliseconds $delays[$attempt]
    }
  }
}


function Find-OneNoteControl($root, $property, $value) {
  $condition = [Windows.Automation.PropertyCondition]::new($property, $value)
  return $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Find-OneNoteComWindow($one, [IntPtr]$hwnd, [string]$pageId = '') {
  if ($null -eq $one) { return $null }
  try {
    $windows = $one.Windows
  } catch {
    return $null
  }
  if ($null -eq $windows) { return $null }
  $targetHandle = $hwnd.ToInt64()
  try {
    $cur = $windows.CurrentWindow
    if ($null -ne $cur) {
      $curHandle = [long]0
      try { $curHandle = [long]$cur.WindowHandle } catch {}
      if ($targetHandle -eq 0 -or $curHandle -eq $targetHandle) { return $cur }
    }
  } catch {}
  $byPage = $null
  $fallback = $null
  try {
    foreach ($w in $windows) {
      if ($null -eq $w) { continue }
      if ($null -eq $fallback) { $fallback = $w }
      if ($targetHandle -ne 0) {
        try {
          if ([long]$w.WindowHandle -eq $targetHandle) { return $w }
        } catch {}
      }
      if ($pageId -and $null -eq $byPage) {
        try {
          if ([string]$w.CurrentPageId -eq $pageId) { $byPage = $w }
        } catch {}
      }
    }
  } catch {}
  if ($null -ne $byPage) { return $byPage }
  return $fallback
}

function Enable-OneNoteFullPageView($one, [IntPtr]$hwnd, [string]$pageId = '', $root = $null) {
  # Idempotent full-page canvas toggle: uses OneNote COM FullPageView first,
  # then a checked UIA TogglePattern (Off -> On only). Never sends blind F11.
  $comWin = Find-OneNoteComWindow $one $hwnd $pageId
  if ($null -ne $comWin) {
    try {
      $already = $false
      try { $already = [bool]$comWin.FullPageView } catch {}
      if ($already) { return $true }
      $setOk = Invoke-OneNoteCom {
        $comWin.FullPageView = $true
        try { return [bool]$comWin.FullPageView } catch { return $true }
      }
      if ($setOk) { return $true }
    } catch {}
  }
  if ($null -ne $root) {
    try {
      $btn = Find-OneNoteControl $root ([Windows.Automation.AutomationElement]::AutomationIdProperty) 'FullPageView'
      if ($null -ne $btn) {
        $toggle = $btn.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
        if ($toggle.Current.ToggleState -eq [Windows.Automation.ToggleState]::On) { return $true }
        if ($toggle.Current.ToggleState -eq [Windows.Automation.ToggleState]::Off) {
          $toggle.Toggle()
          return $true
        }
      }
    } catch {}
  }
  return $false
}

function Enable-OneNoteFullScreen($one, [IntPtr]$hwnd, [string]$pageId = '', $root = $null) {
  if ($hwnd -eq [IntPtr]::Zero) { return $false }
  $SW_MAXIMIZE = 3
  $SW_RESTORE = 9
  $comWin = Find-OneNoteComWindow $one $hwnd $pageId
  $alreadyFullPage = $false
  if ($null -ne $comWin) {
    try { $alreadyFullPage = [bool]$comWin.FullPageView } catch {}
  }
  if ($alreadyFullPage) {
    try {
      if ([TiYouJuOneNote.Native]::IsIconic($hwnd)) {
        [void][TiYouJuOneNote.Native]::ShowWindowAsync($hwnd, $SW_RESTORE)
        Start-Sleep -Milliseconds 60
      }
    } catch {}
    return $true
  }
  $maximized = $false
  try {
    if ([TiYouJuOneNote.Native]::IsIconic($hwnd) -or -not [TiYouJuOneNote.Native]::IsZoomed($hwnd)) {
      [void][TiYouJuOneNote.Native]::ShowWindowAsync($hwnd, $SW_MAXIMIZE)
      Start-Sleep -Milliseconds 60
    }
    $maximized = $true
  } catch {}
  $fullPage = Enable-OneNoteFullPageView $one $hwnd $pageId $root
  return ($fullPage -or $maximized)
}

function Set-OneNoteQuestionViewport($one, [string]$pageId, [switch]$KeepScroll) {
  # Maximize and enter idempotent Full Page View while leaving OneNote's current
  # zoom level untouched (no synthetic Ctrl+Alt+-/+ or F11 keystrokes).
  # Object jumps already place the attempt; keep that scroll position too.
  $hwnd = Get-OneNoteFrameHwnd
  if ($hwnd -eq [IntPtr]::Zero) { return $false }
  $root = $null
  try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $root = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
  } catch {}
  $fullscreen = $false
  try { $fullscreen = [bool](Enable-OneNoteFullScreen $one $hwnd $pageId $root) } catch {}
  if ($KeepScroll) { return $true }
  if ($null -eq $root) { return $fullscreen }
  # Ignore the separate scrollbars in the notebook and page lists.
  $pagePane = $null
  foreach ($name in @('OneNote Page', ('OneNote ' + [char]0x9875))) {
    $pagePane = Find-OneNoteControl $root ([Windows.Automation.AutomationElement]::NameProperty) $name
    if ($pagePane) { break }
  }
  if (-not $pagePane) { return $fullscreen }
  $condition = [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::ScrollBar
  )
  $scrolled = $true
  foreach ($bar in $pagePane.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)) {
    $range = $bar.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
    if ($range.Current.Value -ne $range.Current.Minimum) { $range.SetValue($range.Current.Minimum) }
    if ($range.Current.Value -ne $range.Current.Minimum) { $scrolled = $false }
  }
  return ($scrolled -or $fullscreen)
}

function Get-Hierarchy([object]$one, [string]$hid, [int]$scope) {
  return Invoke-OneNoteCom {
    $x = $null
    [void]$one.GetHierarchy($hid, $scope, [ref]$x)
    if (-not $x) { return '' }
    return $x
  }
}

function Get-PageContent([object]$one, [string]$id) {
  return Invoke-OneNoteCom {
    $x = $null
    [void]$one.GetPageContent($id, [ref]$x)
    if (-not $x) { return '' }
    return $x
  }
}

function Resolve-OneNoteNamespace([string]$Candidate) {
  if ($Candidate -in @(
    'http://schemas.microsoft.com/office/onenote/2007/onenote',
    'http://schemas.microsoft.com/office/onenote/2010/onenote',
    $ONE_NS
  )) {
    return $Candidate
  }
  return $ONE_NS
}

function Set-OneNoteQuestionPage($one, [string]$sectionId, [string]$rawPageXml, [string]$targetId, [switch]$Light) {
  $srcDoc = New-Object System.Xml.XmlDocument
  $srcDoc.PreserveWhitespace = $true
  $srcDoc.LoadXml($rawPageXml)
  if ($srcDoc.DocumentElement.LocalName -ne 'Page' -or $srcDoc.DocumentElement.NamespaceURI -ne $ONE_NS) {
    throw 'Expected OneNote page XML.'
  }

  $created = $false
  $skeleton = $null
  if ($targetId) {
    try {
      $skeleton = Get-PageContent $one $targetId
    } catch {
      $targetId = $null
    }
  }
  if (-not $targetId) {
    $allocatedId = Invoke-OneNoteCom {
      $newPid = $null
      [void]$one.CreateNewPage($sectionId, [ref]$newPid)
      return [string]$newPid
    }
    $targetId = $allocatedId
    if (-not $targetId) { throw 'CreateNewPage returned no page id' }
    $created = $true
    $skeleton = Get-PageContent $one $targetId
  }

  $doc = New-Object System.Xml.XmlDocument
  $doc.PreserveWhitespace = $true
  $doc.LoadXml($skeleton)
  $page = $doc.DocumentElement
  $pageNs = Resolve-OneNoteNamespace ([string]$page.NamespaceURI)
  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace('one', $pageNs)

  if ($pageNs -ne $ONE_NS) {
    $srcDoc = New-Object System.Xml.XmlDocument
    $srcDoc.PreserveWhitespace = $true
    $srcDoc.LoadXml($rawPageXml.Replace($ONE_NS, $pageNs))
  }
  $srcNs = New-Object System.Xml.XmlNamespaceManager($srcDoc.NameTable)
  $srcNs.AddNamespace('one', $pageNs)

  $srcTitle = $srcDoc.DocumentElement.SelectSingleNode('./one:Title', $srcNs)
  if ($srcTitle) {
    $importedTitle = $doc.ImportNode($srcTitle, $true)
    $oldTitle = $page.SelectSingleNode('./one:Title', $ns)
    if ($oldTitle) {
      [void]$page.ReplaceChild($importedTitle, $oldTitle)
    } else {
      $anchor = $page.SelectSingleNode('./one:Outline | ./one:Image | ./one:InkDrawing | ./one:InsertedFile | ./one:MediaFile | ./one:htmlBody', $ns)
      if ($anchor) { [void]$page.InsertBefore($importedTitle, $anchor) } else { [void]$page.AppendChild($importedTitle) }
    }
  }

  $srcOutline = $srcDoc.DocumentElement.SelectSingleNode('./one:Outline', $srcNs)
  $srcChildren = if ($srcOutline) { $srcOutline.SelectSingleNode('./one:OEChildren', $srcNs) } else { $null }
  if ($srcChildren) {
    $outline = $page.SelectSingleNode('./one:Outline', $ns)
    if ($outline) {
      $importedChildren = $doc.ImportNode($srcChildren, $true)
      $ocOld = $outline.SelectSingleNode('./one:OEChildren', $ns)
      if ($ocOld) { [void]$ocOld.ParentNode.ReplaceChild($importedChildren, $ocOld) }
      else { [void]$outline.AppendChild($importedChildren) }
    } else {
      $importedOutline = $doc.ImportNode($srcOutline, $true)
      $titleEl = $page.SelectSingleNode('./one:Title', $ns)
      if ($titleEl) { [void]$page.InsertAfter($importedOutline, $titleEl) } else { [void]$page.AppendChild($importedOutline) }
    }
  }

  try {
    Invoke-OneNoteCom { [void]$one.UpdatePageContent($doc.OuterXml) }
  } catch {
    # A failed update may have succeeded remotely or the page may have since
    # been edited. Clean up only the untouched blank page allocated above.
    if ($created) {
      try {
        if ((Get-PageContent $one $targetId) -ceq $skeleton) {
          [void]$one.DeleteHierarchy($targetId)
        }
      } catch {}
    }
    throw
  }
  $link = $null
  try { [void]$one.GetHyperlinkToObject([string]$targetId, '', [ref]$link) } catch {}

  if ($Light) {
    # Fast mode: practice pages only need page id and hyperlink.
    return [ordered]@{ id = [string]$targetId; link = [string]$link }
  }

  $outlineId = ''
  $focusObjectId = ''
  $objectUrl = ''
  try {
    $afterXml = Get-PageContent $one $targetId
    if ($afterXml) {
      $afterDoc = New-Object System.Xml.XmlDocument
      $afterDoc.PreserveWhitespace = $true
      $afterDoc.LoadXml($afterXml)
      $afterNsUri = Resolve-OneNoteNamespace ([string]$afterDoc.DocumentElement.NamespaceURI)
      $afterNs = New-Object System.Xml.XmlNamespaceManager($afterDoc.NameTable)
      $afterNs.AddNamespace('one', $afterNsUri)
      $firstOutline = $afterDoc.DocumentElement.SelectSingleNode('./one:Outline[@objectID]', $afterNs)
      if ($firstOutline) {
        $outlineId = [string]$firstOutline.GetAttribute('objectID')
        $focusObjectId = $outlineId
        $firstOe = $firstOutline.SelectSingleNode('.//one:OE[@objectID]', $afterNs)
        if ($firstOe) {
          $oeId = [string]$firstOe.GetAttribute('objectID')
          if ($oeId) { $focusObjectId = $oeId }
        }
        if ($outlineId) {
          $objLinkOut = $null
          try { [void]$one.GetHyperlinkToObject([string]$targetId, $outlineId, [ref]$objLinkOut) } catch {}
          if ($objLinkOut) { $objectUrl = [string]$objLinkOut }
        }
      }
    }
  } catch {}

  return [ordered]@{
    id = [string]$targetId
    link = [string]$link
    outlineId = $outlineId
    focusObjectId = $focusObjectId
    objectUrl = $objectUrl
  }
}

function Test-OneNoteInRecycleBin($node) {
  while ($node -and $node.NodeType -eq [System.Xml.XmlNodeType]::Element) {
    foreach ($flag in @('isInRecycleBin', 'isDeletedPages', 'isRecycleBin')) {
      if ($node.GetAttribute($flag) -eq 'true') { return $true }
    }
    $node = $node.ParentNode
  }
  return $false
}

function Test-OneNoteContainerWritable($node) {
  if (Test-OneNoteInRecycleBin $node) { return $false }
  while ($node -and $node.NodeType -eq [System.Xml.XmlNodeType]::Element) {
    foreach ($flag in @('readOnly', 'locked')) {
      if ($node.GetAttribute($flag) -eq 'true') { return $false }
    }
    $node = $node.ParentNode
  }
  return $true
}

function Get-OneNoteNodeSummary($node) {
  if (-not $node) { return $null }
  return [ordered]@{
    id = [string]$node.GetAttribute('ID')
    name = [string]$node.GetAttribute('name')
    path = [string]$node.GetAttribute('path')
  }
}

function Get-OneNoteNotebookNodes($one) {
  $xmlText = Get-Hierarchy $one '' $HS_SECTIONS
  if (-not $xmlText) { return @() }
  $doc = New-Object System.Xml.XmlDocument
  $doc.LoadXml($xmlText)
  return @($doc.SelectNodes("//*[local-name()='Notebook']"))
}

function Get-OneNoteWritableSections($one, [string]$notebookId) {
  $xmlText = Get-Hierarchy $one $notebookId $HS_SECTIONS
  if (-not $xmlText) { return @() }
  $doc = New-Object System.Xml.XmlDocument
  $doc.LoadXml($xmlText)
  $sections = @()
  foreach ($section in $doc.SelectNodes("//*[local-name()='Section']")) {
    if (-not $section.GetAttribute('path')) { continue }
    if (-not (Test-OneNoteContainerWritable $section)) { continue }
    $sections += $section
  }
  return $sections
}

function Find-OneNoteSection($one, [string]$notebookId, [string]$preferredName, [switch]$NoFallback) {
  $sections = @(Get-OneNoteWritableSections $one $notebookId)
  if (-not $sections -or $sections.Count -eq 0) { return $null }
  if ($preferredName) {
    foreach ($section in $sections) {
      if ($section.GetAttribute('name') -eq $preferredName) { return $section }
    }
    foreach ($section in $sections) {
      if ($section.GetAttribute('name') -like ('*' + $preferredName + '*')) { return $section }
    }
  }
  if ($NoFallback) { return $null }
  return $sections[0]
}

function New-OneNoteSection($one, [string]$notebookId, [string]$name) {
  if (-not $notebookId) { throw 'OneNote section creation requires a notebook id.' }
  $safeName = ($name -replace '[\\/:*?"<>|]', ' ').Trim()
  if (-not $safeName) { $safeName = 'TiYouJu' }
  $sectionId = Invoke-OneNoteCom {
    $tmp = $null
    # CreateFileType.cftSection = 3.  Passing the file name relative to the
    # notebook keeps the new section inside that notebook.
    [void]$one.OpenHierarchy(($safeName + '.one'), $notebookId, [ref]$tmp, 3)
    return [string]$tmp
  }
  if (-not $sectionId) { throw 'OneNote did not return a new section id.' }
  return $sectionId
}

function New-OneNoteNotebook($one, [string]$folderPath) {
  $path = [string]$folderPath
  if (-not $path) { throw 'No local notebook path was supplied.' }
  $full = [IO.Path]::GetFullPath($path)
  $parent = Split-Path -Parent $full
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  $hadFolder = Test-Path -LiteralPath $full
  $notebookId = $null
  $lastError = $null

  # Preferred path on current builds: let OneNote create the notebook folder
  # itself.  Some older builds instead require the folder to exist, so the
  # second attempt below creates it and retries.
  if (-not $hadFolder) {
    try {
      $notebookId = Invoke-OneNoteCom {
        $tmp = $null
        [void]$one.OpenHierarchy($full, '', [ref]$tmp, 1)
        return [string]$tmp
      }
    } catch { $lastError = [string]$_.Exception.Message }
  }

  if (-not $notebookId) {
    if (-not (Test-Path -LiteralPath $full)) {
      New-Item -ItemType Directory -Path $full -Force | Out-Null
    }
    $existingToc = @(Get-ChildItem -LiteralPath $full -Filter '*.onetoc2' -File -Force -ErrorAction SilentlyContinue)
    $hadNotebook = ($existingToc.Count -gt 0)

    if ($hadNotebook) {
      try {
        $notebookId = Invoke-OneNoteCom {
          $tmp = $null
          [void]$one.OpenHierarchy($full, '', [ref]$tmp, 0)
          return [string]$tmp
        }
      } catch { $lastError = [string]$_.Exception.Message }
    }
    if (-not $notebookId) {
      try {
        $notebookId = Invoke-OneNoteCom {
          $tmp = $null
          # CreateFileType.cftNotebook = 1.  A local folder keeps ToG / offline
          # machines working without a Microsoft account or OneDrive.
          [void]$one.OpenHierarchy($full, '', [ref]$tmp, 1)
          return [string]$tmp
        }
      } catch { $lastError = [string]$_.Exception.Message }
    }
    if ($notebookId) {
      return [ordered]@{ id = [string]$notebookId; created = (-not $hadNotebook) }
    }
  } else {
    return [ordered]@{ id = [string]$notebookId; created = $true }
  }

  $suffix = ''
  if ($lastError) { $suffix = ': ' + $lastError }
  throw ('OneNote could not create a local notebook at ' + $full + $suffix)
}

function Get-OneNoteUnfiledSection($one, [string]$displayName) {
  # SpecialLocation.slUnfiledNotesSection = 1.  This section exists even when
  # the user has never created a notebook, so it is the last safe fallback.
  $path = $null
  try { [void]$one.GetSpecialLocation(1, [ref]$path) } catch { $path = $null }
  if ($path) {
    try {
      $sectionId = Invoke-OneNoteCom {
        $tmp = $null
        [void]$one.OpenHierarchy([string]$path, '', [ref]$tmp, 0)
        return [string]$tmp
      }
      if ($sectionId) {
        return [ordered]@{ id = $sectionId; name = $displayName; path = [string]$path }
      }
    } catch {}
  }

  try {
    $xmlText = Get-Hierarchy $one '' $HS_SECTIONS
    if ($xmlText) {
      $doc = New-Object System.Xml.XmlDocument
      $doc.LoadXml($xmlText)
      foreach ($section in $doc.SelectNodes("//*[local-name()='UnfiledNotes']//*[local-name()='Section']")) {
        if (Test-OneNoteContainerWritable $section) {
          return [ordered]@{
            id = [string]$section.GetAttribute('ID')
            name = $displayName
            path = [string]$section.GetAttribute('path')
          }
        }
      }
    }
  } catch {}
  return $null
}

function Initialize-OneNoteTarget {
  param(
    $one,
    [string]$notebookPath,
    [string]$notebookName,
    [string]$sectionName,
    [string]$unfiledName,
    [string]$notebookId
  )
  $result = [ordered]@{
    ready = $false
    state = 'no_notebook'
    created_notebook = $false
    created_section = $false
    fallback = ''
    notebook = $null
    section = $null
    error = ''
    warning = ''
  }
  $notebooks = @(Get-OneNoteNotebookNodes $one)
  if ($notebooks.Count -eq 0) {
    # The window can be visible before OneNote has finished loading its
    # notebooks.  Do not create a duplicate notebook in that short window.
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
      Start-Sleep -Milliseconds 400
      try {
        $notebooks = @(Get-OneNoteNotebookNodes $one)
      } catch { break }
      if ($notebooks.Count -gt 0) { break }
    }
  }
  $target = $null
  if ($notebookId) {
    foreach ($notebook in $notebooks) {
      if ($notebook.GetAttribute('ID') -eq $notebookId) { $target = $notebook; break }
    }
  }
  if (-not $target -and $notebookName) {
    foreach ($notebook in $notebooks) {
      if ($notebook.GetAttribute('name') -eq $notebookName -and (Test-OneNoteContainerWritable $notebook)) {
        $target = $notebook
        break
      }
    }
  }
  if (-not $target -and $notebookName) {
    foreach ($notebook in $notebooks) {
      if ($notebook.GetAttribute('name') -like ('*' + $notebookName + '*') -and (Test-OneNoteContainerWritable $notebook)) {
        $target = $notebook
        break
      }
    }
  }
  if (-not $target) {
    foreach ($notebook in $notebooks) {
      if (Test-OneNoteContainerWritable $notebook) { $target = $notebook; break }
    }
  }

  if (-not $target) {
    if (-not $notebookPath) {
      $result.error = 'No local notebook path was supplied.'
      return $result
    }
    try {
      $created = New-OneNoteNotebook $one $notebookPath
      if ($created -and $created.id) {
        $result.created_notebook = [bool]$created.created
        $targetId = [string]$created.id
        $notebooks = @(Get-OneNoteNotebookNodes $one)
        foreach ($notebook in $notebooks) {
          if ($notebook.GetAttribute('ID') -eq $targetId) { $target = $notebook; break }
        }
        if (-not $target) {
          $result.notebook = [ordered]@{ id = $targetId; name = $notebookName; path = $notebookPath }
        }
      }
    } catch {
      $result.error = [string]$_.Exception.Message
    }
  }

  if ($target) {
    $result.notebook = Get-OneNoteNodeSummary $target
    if (-not $result.notebook.name -and $notebookName) { $result.notebook.name = $notebookName }
  }

  if ($result.notebook -and $result.notebook.id) {
    $section = Find-OneNoteSection $one ([string]$result.notebook.id) $sectionName -NoFallback:([bool]$result.created_notebook)
    if ($section) {
      $result.section = Get-OneNoteNodeSummary $section
    } else {
      try {
        $newSectionId = New-OneNoteSection $one ([string]$result.notebook.id) $sectionName
        $result.created_section = $true
        $result.section = [ordered]@{ id = $newSectionId; name = $sectionName; path = '' }
      } catch {
        if (-not $result.error) { $result.error = [string]$_.Exception.Message }
      }
    }
    if ($result.section -and $result.section.id) {
      $result.ready = $true
      $result.state = 'ready'
      return $result
    }
    $result.state = 'no_writable_section'
    return $result
  }

  # Last resort for a profile that has never had a notebook: a standalone
  # .one section can be opened and written without creating a notebook.
  $notebookError = $result.error
  if ($notebookPath) {
    try {
      $folder = [IO.Path]::GetFullPath($notebookPath)
      if (-not (Test-Path -LiteralPath $folder)) {
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
      }
      $sectionFile = Join-Path $folder ($sectionName + '.one')
      $standaloneId = Invoke-OneNoteCom {
        $tmp = $null
        [void]$one.OpenHierarchy($sectionFile, '', [ref]$tmp, 3)
        return [string]$tmp
      }
      if ($standaloneId) {
        $result.ready = $true
        $result.state = 'ready'
        $result.fallback = 'section'
        $result.notebook = [ordered]@{ id = ''; name = ''; path = $notebookPath }
        $result.section = [ordered]@{ id = $standaloneId; name = $sectionName; path = $sectionFile }
        $result.error = ''
        $result.warning = $notebookError
        return $result
      }
    } catch {
      if (-not $result.error) { $result.error = [string]$_.Exception.Message }
    }
  }

  $unfiled = $null
  try { $unfiled = Get-OneNoteUnfiledSection $one $unfiledName } catch {}
  if ($unfiled) {
    $result.ready = $true
    $result.state = 'ready'
    $result.fallback = 'unfiled'
    $result.notebook = [ordered]@{ id = ''; name = ''; path = '' }
    $result.section = $unfiled
    $result.error = ''
    $result.warning = $notebookError
    return $result
  }

  $result.state = 'no_notebook'
  return $result
}

function Find-LegacyPracticeSection($one, [string]$groupId, [string]$practiceId) {
  [xml]$tree = Get-Hierarchy $one $groupId $HS_PAGES
  $pattern = [regex]::Escape("tiyouju://practice/$practiceId") + '(?=["''<\s])'
  $sections = @(foreach ($candidate in $tree.SelectNodes("//*[local-name()='Section']")) {
    if (-not (Test-OneNoteContainerWritable $candidate)) { continue }
    foreach ($page in $candidate.SelectNodes("./*[local-name()='Page']")) {
      if ((Get-PageContent $one ($page.GetAttribute('ID'))) -match $pattern) {
        $candidate
        break
      }
    }
  })
  if ($sections.Count -gt 1) { throw 'More than one OneNote section contains this practice. Check the sections in OneNote.' }
  if ($sections.Count -eq 1) { return $sections[0] }
}

function Get-OrCreatePracticeSection($one, [string]$notebookId, [string]$groupName, [string]$sectionName, [string]$previousId, [string]$recoverPracticeId) {
  [xml]$hier = Get-Hierarchy $one $notebookId $HS_SECTIONS
  $ns = New-Object System.Xml.XmlNamespaceManager($hier.NameTable)
  $ns.AddNamespace('one', $hier.DocumentElement.NamespaceURI)
  $notebook = $hier.SelectSingleNode('/one:Notebooks/one:Notebook | /one:Notebook', $ns)
  if (-not $notebook -or $notebook.GetAttribute('ID') -ne $notebookId -or -not (Test-OneNoteContainerWritable $notebook)) {
    throw 'The selected OneNote notebook is unavailable or read-only.'
  }

  if ($previousId) {
    $savedSection = $notebook.SelectNodes('.//one:Section', $ns) | Where-Object { $_.GetAttribute('ID') -eq $previousId } | Select-Object -First 1
    if ($savedSection -and -not (Test-OneNoteInRecycleBin $savedSection)) {
      if (-not (Test-OneNoteContainerWritable $savedSection)) {
        throw 'The saved practice section is missing or read-only. Check its location in OneNote.'
      }
      return @{ id = $previousId; name = $savedSection.GetAttribute('name') }
    }
    # If the user deleted the practice section (missing or in RecycleBin), clear legacy recovery
    # and fall through cleanly to create/reuse an active section instead of bricking the group.
    $recoverPracticeId = ''
  }

  $section = $null
  $existingNames = @()
  $group = $notebook.SelectNodes('one:SectionGroup', $ns) |
    Where-Object { $_.GetAttribute('name') -eq $groupName -and -not (Test-OneNoteInRecycleBin $_) } |
    Select-Object -First 1
  if ($group) {
    if (-not (Test-OneNoteContainerWritable $group)) { throw 'The practice group is unavailable or read-only.' }
    $groupId = $group.GetAttribute('ID')
    $existingNames = @(
      $group.SelectNodes('one:Section', $ns) |
      Where-Object { -not (Test-OneNoteInRecycleBin $_) } |
      ForEach-Object { $_.GetAttribute('name') }
    )
    if ($recoverPracticeId) {
      # Only recover legacy state without sectionId by scanning pages inside active group.
      $section = Find-LegacyPracticeSection $one $groupId $recoverPracticeId
    }
  } else {
    $groupId = Invoke-OneNoteCom {
      $gid = $null
      # CreateFileType.cftFolder = 2.
      [void]$one.OpenHierarchy($groupName, $notebookId, [ref]$gid, 2)
      return [string]$gid
    }
    if (-not $groupId) { throw 'OneNote did not return a practice group ID.' }
  }
  if ($section) {
    if (-not (Test-OneNoteContainerWritable $section)) { throw 'The practice section is unavailable or read-only.' }
    return @{ id = $section.GetAttribute('ID'); name = $section.GetAttribute('name') }
  }
  # Disambiguate different practice groups on the same day that have the same question count.
  $candidate = $sectionName
  $suffix = 2
  while ($existingNames -contains $candidate) {
    $candidate = "$sectionName ($suffix)"
    $suffix += 1
  }
  $sectionId = Invoke-OneNoteCom {
    $sid = $null
    # CreateFileType.cftSection = 3. The suffix is stripped from the displayed name.
    [void]$one.OpenHierarchy("$candidate.one", $groupId, [ref]$sid, 3)
    return [string]$sid
  }
  if (-not $sectionId) { throw 'OneNote did not return a practice section ID.' }
  return @{ id = [string]$sectionId; name = $candidate }
}

function Get-PracticePages($one, [string]$sectionId) {
  [xml]$xml = Get-Hierarchy $one $sectionId $HS_PAGES
  return $xml.SelectNodes("//*[local-name()='Page']")
}

function Set-PracticePageOrder($one, [string]$notebookId, [string]$sectionId, [string[]]$order) {
  [xml]$source = Get-Hierarchy $one $notebookId $HS_SECTIONS
  $node = $source.SelectNodes("//*[local-name()='Section']") | Where-Object { $_.GetAttribute('ID') -eq $sectionId } | Select-Object -First 1
  if (-not $node) { throw 'Practice section unavailable for reordering.' }

  $hierNs = Resolve-OneNoteNamespace ([string]$source.DocumentElement.NamespaceURI)
  $update = New-Object System.Xml.XmlDocument
  $root = $update.CreateElement('one', 'Notebooks', $hierNs)
  [void]$update.AppendChild($root)
  $parent = $null
  while ($node -and $node.NodeType -eq [System.Xml.XmlNodeType]::Element -and $node.LocalName -ne 'Notebooks') {
    $entry = $update.CreateElement('one', $node.LocalName, $hierNs)
    $entry.SetAttribute('ID', $node.GetAttribute('ID'))
    if ($parent) {
      [void]$entry.AppendChild($parent)
    } else {
      foreach ($id in $order) {
        $page = $update.CreateElement('one', 'Page', $hierNs)
        $page.SetAttribute('ID', $id)
        [void]$entry.AppendChild($page)
      }
    }
    $parent = $entry
    $node = $node.ParentNode
  }
  [void]$root.AppendChild($parent)
  Invoke-OneNoteCom { [void]$one.UpdateHierarchy($update.OuterXml) }
}

function Open-PracticePages($one, $params) {
  $notebookId = [string]$params.notebookId
  $section = Get-OrCreatePracticeSection $one $notebookId ([string]$params.group) ([string]$params.name) ([string]$params.sectionId) ([string]$params.recoverPracticeId)
  $sectionId = $section.id
  $known = @{}
  $allIds = @(Get-PracticePages $one $sectionId | ForEach-Object { $_.GetAttribute('ID') })
  foreach ($item in $params.items) {
    $savedId = [string]$item.practicePageId
    if (-not $savedId -or $savedId -notin $allIds) { $savedId = [string]$item.existingPageId }
    if ($savedId -and $savedId -in $allIds) { $known[[string]$item.id] = $savedId }
  }
  if ($known.Count -lt $params.items.Count) {
    foreach ($id in $allIds) {
      if ($id -in $known.Values) { continue }
      $xml = Get-PageContent $one $id
      if ($xml -match 'tiyouju://question/(?<id>[a-f0-9-]{36})(?=["''<\s])') {
        $qid = $Matches.id
        if (-not $known.ContainsKey($qid)) { $known[$qid] = $id }
      }
    }
  }

  $results = @()
  $errors = @()
  foreach ($item in $params.items) {
    $qid = [string]$item.id
    try {
      $id = $known[$qid]
      if ($id) {
        # 已有页面只在题目还缺笔记记录时才取链接；平时连续 2~20 页，
        # 这里不再逐页多跑一次 COM。
        $link = ''
        if ([bool]$item.needLink) {
          try { [void]$one.GetHyperlinkToObject($id, '', [ref]$link) } catch {}
        }
        $result = [ordered]@{ id = $id; link = [string]$link }
      } else {
        if (-not $item.pageXml) { throw 'The source image for this question is unavailable.' }
        $result = Set-OneNoteQuestionPage $one $sectionId ([string]$item.pageXml) '' -Light
        $allIds += $result.id
      }
      $results += @{ questionId = $qid; page = $result }
    } catch {
      $errors += @{ questionId = $qid; error = $_.Exception.Message }
    }
  }

  $navigation = [ordered]@{ navigated = $false; focused = $false; has_window = $false }
  $firstPage = ''
  if (-not $errors.Count -and $results.Count) {
    $practiceIds = @($results | ForEach-Object { $_.page.id })
    $order = $practiceIds + @($allIds | Where-Object { $_ -notin $practiceIds })
    if (($order -join '|') -ne ($allIds -join '|')) {
      Set-PracticePageOrder $one $notebookId $sectionId $order
      $actual = @(Get-PracticePages $one $sectionId | ForEach-Object { $_.GetAttribute('ID') })
      if (($order -join '|') -ne ($actual -join '|')) { throw 'OneNote did not confirm the requested practice page order.' }
    }
    $firstPage = $practiceIds[0]
    # 第一页的链接留给后端做「COM 切不过去时用系统协议补开」的兜底。
    $firstLink = ''
    try { [void]$one.GetHyperlinkToObject($firstPage, '', [ref]$firstLink) } catch {}
    foreach ($row in $results) {
      if ($row.page.id -eq $firstPage) { $row.page['link'] = [string]$firstLink; break }
    }
    if ([bool]$params.navigateFirst) {
      # 同一个 PowerShell 进程里顺手切到第一页：省掉后端再起一次
      # navigate 桥接（每次约 1.4 秒）。失败就交给后端走原来的兜底。
      try {
        if (-not (Has-VisibleOneNoteFrame)) { [void](Ensure-OneNoteWindow -TimeoutSeconds 9) }
        [void]$one.NavigateTo($firstPage)
        $focused = $false
        try { $focused = [bool](Show-OneNoteForeground) } catch { $focused = $false }
        if (-not $focused -and (Has-VisibleOneNoteFrame)) {
          Start-Sleep -Milliseconds 180
          try { $focused = [bool](Show-OneNoteForeground) } catch { $focused = $false }
        }
        $hasWindow = [bool](Has-VisibleOneNoteFrame)
        $viewportApplied = $false
        if ($hasWindow) {
          try { $viewportApplied = [bool](Set-OneNoteQuestionViewport $one $firstPage) } catch {}
        }
        $navigation = [ordered]@{ navigated = $true; focused = $focused; has_window = $hasWindow; viewport_applied = $viewportApplied }
      } catch {
        $navigation = [ordered]@{
          navigated = $false
          focused = $false
          has_window = [bool](Has-VisibleOneNoteFrame)
          error = $_.Exception.Message
        }
      }
    }
  }
  return @{
    section = $section.name
    sectionId = $sectionId
    firstPageId = $firstPage
    pages = @($results)
    errors = @($errors)
    navigation = $navigation
  }
}

# ---------- HTML -> text (the OneNote page body is HTML inside CDATA) ----------
function Convert-HtmlToText([string]$html) {
  if (-not $html) { return '' }
  $s = $html
  $s = [regex]::Replace($s, '(?is)<!--.*?-->', '')
  $s = [regex]::Replace($s, '(?i)<br\s*/?>', "`n")
  $s = [regex]::Replace($s, '(?i)</p\s*>', "`n")
  $s = [regex]::Replace($s, '(?i)</div\s*>', "`n")
  $s = [regex]::Replace($s, '(?i)</li\s*>', "`n")
  $s = [regex]::Replace($s, '(?i)<li[^>]*>', '- ')
  $s = [regex]::Replace($s, '(?i)</t[dh]\s*>', "`t")
  $s = [regex]::Replace($s, '<[^>]+>', '')
  $s = [System.Net.WebUtility]::HtmlDecode($s)
  $s = $s -replace "[`r`n]+", "`n"
  $s = $s -replace "[ \t]{2,}", ' '
  return $s.Trim()
}

# ---------- Page XML -> { title, text, blocks } ----------
function Convert-PageXml([string]$pageXml) {
  $res = [ordered]@{ title = ''; text = ''; blocks = @() }
  if (-not $pageXml) { return $res }
  try { $doc = New-Object System.Xml.XmlDocument; $doc.PreserveWhitespace = $true; $doc.LoadXml($pageXml) }
  catch { return $res }

  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace('one', $doc.DocumentElement.NamespaceURI)

  # title lives in <one:Title><one:OE><one:T><![CDATA[html]]></one:T></one:OE></one:Title>
  $tnode = $doc.SelectSingleNode('//one:Title/one:OE/one:T', $ns)
  if (-not $tnode) { $tnode = $doc.SelectSingleNode('//one:Title//one:T', $ns) }
  if ($tnode) { $res.title = (Convert-HtmlToText $tnode.InnerText) }

  $lines = New-Object System.Collections.ArrayList
  # body outline elements: <one:Outline><one:OEChildren><one:OE><one:T>...
  foreach ($oe in $doc.SelectNodes('//one:Outline//one:OE', $ns)) {
    $t = $oe.SelectSingleNode('./one:T', $ns)
    if ($t) {
      $txt = Convert-HtmlToText $t.InnerText
      if ($txt) { [void]$lines.Add($txt) }
    }
  }
  if ($lines.Count -eq 0) {
    # fallback: raw regex over <one:OE> blocks
    foreach ($m in [regex]::Matches($pageXml, '(?s)<one:OE\b.*?</one:OE>')) {
      $tm = [regex]::Match($m.Value, '(?s)<one:T\b[^>]*>(.*?)</one:T>')
      if ($tm.Success) {
        $txt = Convert-HtmlToText $tm.Groups[1].Value
        if ($txt) { [void]$lines.Add($txt) }
      }
    }
  }
  $res.blocks = @($lines)
  $res.text = ($lines -join "`n")
  return $res
}

# ---------- walk hierarchy into a flat structure ----------
function Get-SectionList($container, $ns) {
  # sections may sit under <one:SectionGroup>, so walk descendants
  $sections = @()
  foreach ($sec in $container.SelectNodes('.//one:Section', $ns)) {
    # Sections with path="" are read-only scratch copies left behind by
    # OpenHierarchy (backup snapshots we scanned).  They are not user
    # content, so they are skipped unless includeScratch is set.
    if (-not $script:IncludeScratch) {
      if (-not $sec.GetAttribute('path')) { continue }
    }
    # nearest ancestor SectionGroup name (that is where the section really lives)
    $grp = ''
    $anc = $sec.ParentNode
    while ($anc -ne $null -and $anc.NodeType -eq [System.Xml.XmlNodeType]::Element) {
      if ($anc.LocalName -eq 'SectionGroup') { $grp = $anc.GetAttribute('name'); break }
      $anc = $anc.ParentNode
    }
    $pages = @()
    foreach ($pg in $sec.SelectNodes('.//one:Page', $ns)) {
      $pages += [ordered]@{
        id = $pg.GetAttribute('ID')
        name = $pg.GetAttribute('name')
        dateTime = $pg.GetAttribute('dateTime')
        lastModifiedTime = $pg.GetAttribute('lastModifiedTime')
        pageLevel = $pg.GetAttribute('pageLevel')
      }
    }
    $sections += [ordered]@{
      id = $sec.GetAttribute('ID')
      name = $sec.GetAttribute('name')
      group = $grp
      path = $sec.GetAttribute('path')
      lastModifiedTime = $sec.GetAttribute('lastModifiedTime')
      color = $sec.GetAttribute('color')
      pages = @($pages)
    }
  }
  return $sections
}

function Get-HierarchyTree([string]$hierXml) {
  $doc = New-Object System.Xml.XmlDocument
  $doc.LoadXml($hierXml)
  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace('one', $doc.DocumentElement.NamespaceURI)

  $notebooks = @()
  foreach ($nb in $doc.SelectNodes('/one:Notebooks/one:Notebook', $ns)) {
    $sections = Get-SectionList $nb $ns
    $groupNames = @()
    foreach ($g in $nb.SelectNodes('.//one:SectionGroup', $ns)) {
      $gn = $g.GetAttribute('name')
      if ($gn) { $groupNames += $gn }
    }
    $notebooks += [ordered]@{
      id = $nb.GetAttribute('ID')
      name = $nb.GetAttribute('name')
      path = $nb.GetAttribute('path')
      lastModifiedTime = $nb.GetAttribute('lastModifiedTime')
      color = $nb.GetAttribute('color')
      kind = 'notebook'
      sectionGroups = @($groupNames)
      sections = @($sections)
    }
  }

  # root-level containers that are siblings of <one:Notebook>
  # OpenSections holds sections OneNote has open but not filed (e.g. the local 日记 section)
  $extras = @(
    @{ xp = '/one:Notebooks/one:OpenSections';  label = 'OpenSections' },
    @{ xp = '/one:Notebooks/one:UnfiledNotes'; label = 'UnfiledNotes' }
  )
  foreach ($e in $extras) {
    $node = $doc.SelectSingleNode($e.xp, $ns)
    if (-not $node) { continue }
    $sections = Get-SectionList $node $ns
    $loose = @()
    foreach ($pg in $node.SelectNodes('.//one:Page', $ns)) {
      $par = $pg.ParentNode
      if (-not $par -or $par.LocalName -ne 'Section') {
        $loose += [ordered]@{
          id = $pg.GetAttribute('ID')
          name = $pg.GetAttribute('name')
          dateTime = $pg.GetAttribute('dateTime')
          lastModifiedTime = $pg.GetAttribute('lastModifiedTime')
          pageLevel = $pg.GetAttribute('pageLevel')
        }
      }
    }
    if (($sections.Count -eq 0) -and ($loose.Count -eq 0)) { continue }
    $notebooks += [ordered]@{
      id = $node.GetAttribute('ID')
      name = $e.label
      path = $node.GetAttribute('path')
      lastModifiedTime = $node.GetAttribute('lastModifiedTime')
      color = ''
      kind = $e.label
      sectionGroups = @()
      sections = @($sections)
      loosePages = @($loose)
    }
  }
  return $notebooks
}

function Save-Utf8([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

# ---------- page content authoring ----------
function Escape-Xml([string]$s) {
  if ($null -eq $s) { return '' }
  return $s.Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;').Replace('"', '&quot;')
}

# CDATA payloads must not contain the "]]>" terminator
function Escape-Cdata([string]$s) {
  if ($null -eq $s) { return '' }
  return $s.Replace(']]>', ']]&gt;')
}

$ONE_NS = 'http://schemas.microsoft.com/office/onenote/2013/onenote'

function New-OneElement($doc, $localName) {
  return $doc.CreateElement('one', $localName, $ONE_NS)
}

function New-OneTextElement($doc, [string]$text) {
  $t = New-OneElement $doc 'T'
  $payload = (Escape-Cdata $text).Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;')
  [void]$t.AppendChild($doc.CreateCDataSection($payload))
  return $t
}

function Set-PageText([string]$pageXml, [string]$title, [string]$text) {
  # Verified recipe: keep the <one:Outline> shell (Position/Size) and swap only its
  # <one:OEChildren> content; OneNote ignores a wholesale Outline replacement.
  # DOM edits keep the child order valid (QuickStyleDef, PageSettings, Title, Outline...),
  # otherwise OneNote rejects the page with a content-model error.
  $doc = New-Object System.Xml.XmlDocument
  $doc.PreserveWhitespace = $true
  $doc.LoadXml($pageXml)
  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace('one', $ONE_NS)
  $page = $doc.DocumentElement

  if ($title) {
    $oldTitle = $page.SelectSingleNode('./one:Title', $ns)
    $titleEl = New-OneElement $doc 'Title'
    $oe = New-OneElement $doc 'OE'
    [void]$oe.AppendChild((New-OneTextElement $doc $title))
    [void]$titleEl.AppendChild($oe)
    if ($oldTitle) {
      [void]$page.ReplaceChild($titleEl, $oldTitle)
    } else {
      $anchor = $page.SelectSingleNode('./one:Outline | ./one:Image | ./one:InkDrawing | ./one:InsertedFile | ./one:MediaFile | ./one:htmlBody', $ns)
      if ($anchor) { [void]$page.InsertBefore($titleEl, $anchor) } else { [void]$page.AppendChild($titleEl) }
    }
  }

  if ($null -ne $text -and $text.Length -gt 0) {
    $ocNew = New-OneElement $doc 'OEChildren'
    foreach ($line in ($text -split "`r?`n")) {
      $t = $line.TrimEnd()
      if (-not $t.Trim()) { continue }
      $oe = New-OneElement $doc 'OE'
      [void]$oe.AppendChild((New-OneTextElement $doc $t))
      [void]$ocNew.AppendChild($oe)
    }
    $outline = $page.SelectSingleNode('./one:Outline', $ns)
    if ($outline) {
      $ocOld = $outline.SelectSingleNode('./one:OEChildren', $ns)
      if ($ocOld) { [void]$ocOld.ParentNode.ReplaceChild($ocNew, $ocOld) }
      else { [void]$outline.AppendChild($ocNew) }
    } else {
      $ol = New-OneElement $doc 'Outline'
      [void]$ol.AppendChild($ocNew)
      $titleEl = $page.SelectSingleNode('./one:Title', $ns)
      if ($titleEl) { [void]$page.InsertAfter($ol, $titleEl) } else { [void]$page.AppendChild($ol) }
    }
  }
  return $doc.OuterXml
}

# ---------- hierarchy changes (remove a page through UpdateHierarchy) ----------
function New-RemovePageXml([string]$hierXml, [string]$pageId) {
  $doc = New-Object System.Xml.XmlDocument
  $doc.LoadXml($hierXml)
  $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
  $ns.AddNamespace('one', 'http://schemas.microsoft.com/office/onenote/2013/onenote')

  $pg = $doc.SelectSingleNode("//one:Page[@ID='" + $pageId + "']", $ns)
  if (-not $pg) { throw ('page not found in hierarchy: ' + $pageId) }

  $sec = $pg.ParentNode
  while ($sec -and $sec.LocalName -ne 'Section') { $sec = $sec.ParentNode }
  if (-not $sec) { throw 'section ancestor not found' }
  $secId = $sec.GetAttribute('ID')

  # section may live under one or more SectionGroups
  $groups = @()
  $walk = $sec.ParentNode
  while ($walk -and $walk.LocalName -ne 'Notebook' -and $walk.LocalName -ne 'Notebooks') {
    if ($walk.LocalName -eq 'SectionGroup') { $groups = @($walk.GetAttribute('ID')) + $groups }
    $walk = $walk.ParentNode
  }
  $nb = $walk
  if ($nb -and $nb.LocalName -eq 'Notebook') { $nbId = $nb.GetAttribute('ID') } else { $nbId = '' }

  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('<?xml version="1.0"?><one:Notebooks xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote">')
  if ($nbId) { [void]$sb.Append('<one:Notebook ID="' + $nbId + '">') }
  foreach ($g in $groups) { [void]$sb.Append('<one:SectionGroup ID="' + $g + '">') }
  [void]$sb.Append('<one:Section ID="' + $secId + '">')
  [void]$sb.Append('<one:Page ID="' + $pageId + '"><one:Remove/></one:Page>')
  [void]$sb.Append('</one:Section>')
  for ($i = $groups.Count - 1; $i -ge 0; $i--) { [void]$sb.Append('</one:SectionGroup>') }
  if ($nbId) { [void]$sb.Append('</one:Notebook>') }
  [void]$sb.Append('</one:Notebooks>')
  return $sb.ToString()
}

# ================= main =================
$one = $null
$req = Read-JsonFile $Request
$op = [string]$req.op
$params = $req.params
$data = $null

# scratch copies (path="") are hidden unless explicitly requested
$script:IncludeScratch = $false
if ($params -and $params.includeScratch) { $script:IncludeScratch = $true }

$exitCode = 0
try {
  if ($op -eq 'ensure_window') {
    $ready = Ensure-OneNoteWindow -TimeoutSeconds 15
    $focused = $false
    if ($ready) {
      try { $focused = [bool](Show-OneNoteForeground -Maximize) } catch { $focused = $false }
    }
    $data = [ordered]@{ ready = [bool]$ready; focused = $focused }
  }
  elseif ($op -eq 'ensure_ready') {
    # One-shot readiness probe: start/wait for OneNote, open or create a local
    # notebook, then guarantee a writable section.  Unlike the older `list`
    # path this never treats "no notebook" as a terminal error.
    $windowReady = [bool](Ensure-OneNoteWindow -TimeoutSeconds 25)
    $info = [ordered]@{
      ready = $false
      state = 'no_notebook'
      created_notebook = $false
      created_section = $false
      fallback = ''
      notebook = $null
      section = $null
      window = $windowReady
      error = ''
      warning = ''
    }
    $exe = Get-OneNoteExecutable
    try {
      # COM activation can fail for a short moment after the window appears;
      # retry instead of reporting "com_unavailable" on a cold start.
      $one = Get-OneNoteReady
      $info = Initialize-OneNoteTarget $one ([string]$params.notebookPath) ([string]$params.notebookName) ([string]$params.sectionName) ([string]$params.unfiledName) ([string]$params.notebookId)
      $info.window = $windowReady
    } catch {
      if (-not $exe) {
        $info.state = 'not_installed'
      } elseif ($windowReady) {
        # The window is up but COM is not answering yet: on a fresh profile this
        # is usually the first-run / sign-in screen waiting for a choice.
        $info.state = 'first_run'
      } else {
        $info.state = 'com_unavailable'
      }
      $info.error = [string]$_.Exception.Message
      $info.window = $windowReady
    }
    $data = $info
  }
  else {
    $hasVisibleWindow = Has-VisibleOneNoteFrame
    if (-not (Has-VisibleOneNoteWindow) -and $op -ne 'publish') {
      if ($op -in @('navigate', 'create', 'create_xml')) {
        $hasVisibleWindow = [bool](Ensure-OneNoteWindow -TimeoutSeconds 9)
      } elseif ($op -eq 'practice_pages') {
        $silentPractice = -not ($params -and [bool]$params.navigateFirst)
        $hasVisibleWindow = [bool](Ensure-OneNoteWindow -TimeoutSeconds 12 -Silent:$silentPractice)
      } else {
        $hasVisibleWindow = [bool](Ensure-OneNoteWindow -TimeoutSeconds 9 -Silent)
      }
      if (-not $hasVisibleWindow) { $hasVisibleWindow = Has-VisibleOneNoteFrame }
    }
    $quickCom = (($op -eq 'navigate' -or $op -eq 'hyperlink') -and $hasVisibleWindow)
    $one = Get-OneNote -Quick:$quickCom

    switch ($op) {

    'hierarchy' {
      $scope = 4
      if ($params -and $params.scope) { $scope = [int]$params.scope }
      $data = [ordered]@{ xml = (Get-Hierarchy $one ([string]$params.id) $scope) }
    }

    'list' {
      $listScope = if ($params -and $params.includePages) { $HS_PAGES } else { $HS_SECTIONS }
      $hier = Get-Hierarchy $one '' $listScope
      $tree = Get-HierarchyTree $hier
      $summary = @()
      foreach ($nb in $tree) {
        $pgCount = (@($nb.sections | ForEach-Object { $_.pages.Count }) | Measure-Object -Sum).Sum
        if ($nb.Contains('loosePages')) { $pgCount = $pgCount + $nb.loosePages.Count }
        $summary += [ordered]@{
          name = $nb.name; id = $nb.id; path = $nb.path
          kind = $nb.kind
          groups = $nb.sectionGroups.Count
          sections = $nb.sections.Count
          pages = $pgCount
        }
      }
      $data = [ordered]@{ notebooks = @($summary) }
    }

    'page' {
      $xml = Get-PageContent $one ([string]$params.id)
      $conv = Convert-PageXml $xml
      $data = [ordered]@{ id = [string]$params.id; title = $conv.title; text = $conv.text; blocks = @($conv.blocks); xml = $xml }
    }

    'dump' {
      $outDir = [string]$params.outDir
      if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
      $xmlDir = Join-Path $outDir 'xml'
      if (-not (Test-Path $xmlDir)) { New-Item -ItemType Directory -Path $xmlDir -Force | Out-Null }

      $hier = Get-Hierarchy $one '' $HS_PAGES
      Save-Utf8 (Join-Path $outDir 'hierarchy.xml') $hier
      $tree = Get-HierarchyTree $hier

      $jsonl = Join-Path $outDir 'pages.jsonl'
      $sw = New-Object System.IO.StreamWriter($jsonl, $false, (New-Object System.Text.UTF8Encoding($false)))
      $mdSb = New-Object System.Text.StringBuilder
      $total = 0; $totalXml = 0; $ok = 0; $fail = 0

      try {
        foreach ($nb in $tree) {
          [void]$mdSb.AppendLine("## " + $nb.name)
          [void]$mdSb.AppendLine("")
          foreach ($sec in $nb.sections) {
            [void]$mdSb.AppendLine("### " + $sec.name)
            [void]$mdSb.AppendLine("")
            # recycle bin sections hold already-deleted pages; skip them
            # unless explicitly requested
            $skipBin = ($sec.path -like '*RecycleBin*')
            if ($skipBin -and -not $params.includeRecycleBin) { continue }
            foreach ($pg in $sec.pages) {
              $total++
              $pxml = ''
              $conv = $null
              try {
                $pxml = Get-PageContent $one $pg.id
                $conv = Convert-PageXml $pxml
                $ok++
                $totalXml += $pxml.Length
              } catch {
                $fail++
              }
              $title = $pg.name
              if ($conv -and $conv.title) { $title = $conv.title }
              $safeId = ($pg.id -replace '[^0-9A-Za-z]', '_')
              if ($pxml) { Save-Utf8 (Join-Path $xmlDir ($safeId + '.xml')) $pxml }
              $rec = [ordered]@{
                id = $pg.id
                notebook = $nb.name
                section = $sec.name
                title = $title
                dateTime = $pg.dateTime
                lastModifiedTime = $pg.lastModifiedTime
                pageLevel = $pg.pageLevel
                xmlBytes = $pxml.Length
                text = if ($conv) { $conv.text } else { '' }
              }
              $sw.WriteLine(($rec | ConvertTo-Json -Depth 8 -Compress))

              [void]$mdSb.AppendLine("#### " + $title)
              [void]$mdSb.AppendLine("")
              [void]$mdSb.AppendLine("- notebook: " + $nb.name + " | section: " + $sec.name + " | date: " + $pg.dateTime)
              [void]$mdSb.AppendLine("- id: `"$($pg.id)`"")
              [void]$mdSb.AppendLine("")
              if ($conv) {
                foreach ($b in $conv.blocks) { [void]$mdSb.AppendLine($b) }
              }
              [void]$mdSb.AppendLine("")
            }
          }
        }
      } finally { $sw.Close() }

      Save-Utf8 (Join-Path $outDir 'all.md') $mdSb.ToString()
      $stats = [ordered]@{
        notebooks = $tree.Count
        sections = (@($tree | ForEach-Object { $_.sections.Count }) | Measure-Object -Sum).Sum
        pages = $total
        pagesRead = $ok
        pagesFailed = $fail
        totalXmlBytes = $totalXml
        outDir = $outDir
      }
      Save-Utf8 (Join-Path $outDir 'stats.json') (($stats | ConvertTo-Json -Depth 6))
      $data = $stats
    }

    'publish' {
      # Publish(bstrHierarchyID, bstrTargetFilePath, pfPublishFormat[, bstrCLSIDofExporter])
      # PublishFormat: pfOneNote=0 pfOneNotePackage=1 pfMHTML=2 pfPDF=3 pfXPS=4 pfWord=5 pfEMF=6 pfHTML=7 pfOneNote2007=8
      $id = [string]$params.id
      $dest = [string]$params.dest
      $pf = 3
      if ($params.format) { $pf = [int]$params.format }
      $clsid = [string]$params.clsid
      $silent = [bool]($params.silent)
      $ensureWin = [bool]($params.ensureWindow)
      $prevFg = [IntPtr]::Zero
      if ($silent) {
        try { $prevFg = [TiYouJuOneNote.Native]::GetForegroundWindow() } catch { $prevFg = [IntPtr]::Zero }
      }
      if (-not $silent -and ($ensureWin -or -not (Has-VisibleOneNoteFrame))) {
        [void](Ensure-OneNoteWindow -TimeoutSeconds 12)
        $one = Get-OneNote
      }
      if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Force }
      $publishedOk = $false
      for ($attempt = 0; $attempt -lt 2; $attempt++) {
        try {
          if ($clsid) { [void]$one.Publish($id, $dest, $pf, $clsid) }
          else { [void]$one.Publish($id, $dest, $pf) }
          $publishedOk = $true
          break
        } catch {
          if ($attempt -eq 0 -and (Ensure-OneNoteWindow -TimeoutSeconds 12 -Silent:$silent)) {
            $one = Get-OneNote
            continue
          }
          throw
        }
      }
      # OneNote can finish writing the file after Publish returns
      for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-Path -LiteralPath $dest) {
          $sz = (Get-Item -LiteralPath $dest).Length
          if ($sz -gt 0) { break }
        }
      }
      if ($silent -and $prevFg -ne [IntPtr]::Zero) {
        try {
          $curFg = [TiYouJuOneNote.Native]::GetForegroundWindow()
          if ($curFg -ne $prevFg) {
            [void][TiYouJuOneNote.Native]::SetForegroundWindow($prevFg)
          }
        } catch {}
      }
      $bytes = 0
      $exists = $false
      if (Test-Path -LiteralPath $dest) { $exists = $true; $bytes = (Get-Item -LiteralPath $dest).Length }
      $data = [ordered]@{ dest = $dest; bytes = $bytes; exists = $exists; publishFormat = $pf; published = $publishedOk }
    }

    'create' {
      # CreateNewPage(bstrSectionID, out pbstrPageID) then UpdatePageContent(pageXml)
      $sectionId = [string]$params.sectionId
      $newId = $null
      [void]$one.CreateNewPage($sectionId, [ref]$newId)
      if (-not $newId) { throw 'CreateNewPage returned no page id' }
      $title = [string]$params.title
      $text = [string]$params.text
      if ($title -or $text) {
        $skeleton = Get-PageContent $one $newId
        $patched = Set-PageText $skeleton $title $text
        [void]$one.UpdatePageContent($patched)
      }
      $link = $null
      try { [void]$one.GetHyperlinkToObject([string]$newId, '', [ref]$link) } catch {}
      $data = [ordered]@{ id = [string]$newId; link = [string]$link }
    }

    'create_xml' {
      $data = Set-OneNoteQuestionPage $one ([string]$params.sectionId) ([string]$params.pageXml) ([string]$params.pageId)
    }

    'update' {
      $id = [string]$params.id
      $title = [string]$params.title
      $text = [string]$params.text
      $skeleton = Get-PageContent $one $id
      $patched = Set-PageText $skeleton $title $text
      [void]$one.UpdatePageContent($patched)
      $data = [ordered]@{ id = $id; updated = $true }
    }

    'update_raw' {
      # raw page XML straight into UpdatePageContent (for schema experiments)
      $id = [string]$params.id
      $body = [string]$params.bodyXml
      [void]$one.UpdatePageContent($body)
      $data = [ordered]@{ id = $id; updated = $true; bytes = $body.Length }
    }

    'update_hierarchy' {
      # raw hierarchy-changes XML (add/remove/move sections and pages)
      $body = [string]$params.bodyXml
      [void]$one.UpdateHierarchy($body)
      $data = [ordered]@{ updated = $true; bytes = $body.Length }
    }

    'delete' {
      # no DeletePage in the object model: page removal goes through DeleteHierarchy
      $id = [string]$params.id
      [void]$one.DeleteHierarchy($id)
      $data = [ordered]@{ id = $id; deleted = $true }
    }

    'delete_hierarchy' {
      $oid = [string]$params.objectId
      [void]$one.DeleteHierarchy($oid)
      $data = [ordered]@{ objectId = $oid; deleted = $true }
    }

    'delete_page_content' {
      $pid2 = [string]$params.pageId
      $oid = [string]$params.objectId
      [void]$one.DeletePageContent($pid2, $oid)
      $data = [ordered]@{ pageId = $pid2; objectId = $oid; deleted = $true }
    }

    'find' {
      # FindPages(startNodeId, searchString, out xml, includeUnindexedPages, display)
      $x = $null
      [void]$one.FindPages([string]$params.startId, [string]$params.query, [ref]$x, $true, $true)
      $data = [ordered]@{ xml = [string]$x }
    }

    'open_hierarchy' {
      # OpenHierarchy(path, relativeToObjectId, out objectId, createFileType)
      $x = $null
      [void]$one.OpenHierarchy([string]$params.path, [string]$params.relativeTo, [ref]$x, 0)
      $data = [ordered]@{ objectId = [string]$x }
    }

    'practice_pages' {
      $data = Open-PracticePages $one $params
    }

    'open_package' {
      $x = $null
      [void]$one.OpenPackage([string]$params.path, [string]$params.dest, [ref]$x)
      $data = [ordered]@{ path = [string]$x }
    }

    'special_location' {
      $x = $null
      [void]$one.GetSpecialLocation([int]$params.kind, [ref]$x)
      $data = [ordered]@{ path = [string]$x }
    }

    'binary_content' {
      # GetBinaryPageContent(pageId, callbackId, out base64)
      $x = $null
      [void]$one.GetBinaryPageContent([string]$params.pageId, [string]$params.callbackId, [ref]$x)
      $data = [ordered]@{ base64 = [string]$x }
    }

    'navigate' {
      if (-not (Has-VisibleOneNoteFrame)) {
        [void](Ensure-OneNoteWindow -TimeoutSeconds 9)
      }
      $targetId = [string]$params.id
      $objectId = if ($params.objectId) { [string]$params.objectId } else { '' }
      $objectNavigated = $false
      if ($objectId) {
        try {
          [void]$one.NavigateTo($targetId, $objectId)
          $objectNavigated = $true
        } catch {
          # Showing the page is useful, but it is not a successful object jump.
          [void]$one.NavigateTo($targetId)
        }
      } else {
        [void]$one.NavigateTo($targetId)
      }
      $focused = $false
      try { $focused = [bool](Show-OneNoteForeground) } catch { $focused = $false }
      if (-not $focused -and (Has-VisibleOneNoteFrame)) {
        Start-Sleep -Milliseconds 180
        try { $focused = [bool](Show-OneNoteForeground) } catch { $focused = $false }
      }
      $hasWindow = Has-VisibleOneNoteFrame
      $viewportApplied = $false
      if ($hasWindow) {
        try { $viewportApplied = [bool](Set-OneNoteQuestionViewport $one $targetId -KeepScroll:([bool]$objectId)) } catch {}
      }
      $data = [ordered]@{ id = $targetId; objectId = $objectId; navigated = $true; object_navigated = $objectNavigated; focused = $focused; has_window = $hasWindow; viewport_applied = $viewportApplied }
    }

    'hyperlink' {
      $link = $null
      $objectId = if ($params.objectId) { [string]$params.objectId } else { '' }
      [void]$one.GetHyperlinkToObject([string]$params.id, $objectId, [ref]$link)
      $data = [ordered]@{ id = [string]$params.id; objectId = $objectId; link = [string]$link }
    }

    'append_outline' {
      $targetPageId = [string]$params.pageId
      $rawOutlineXml = [string]$params.outlineXml
      $marker = if ($params.marker) { [string]$params.marker } else { '' }
      if (-not $targetPageId) { throw 'pageId is required' }
      if (-not $rawOutlineXml) { throw 'outlineXml is required' }

      $beforeXml = Get-PageContent $one $targetPageId
      if (-not $beforeXml) { throw ('page not found: ' + $targetPageId) }

      $doc = New-Object System.Xml.XmlDocument
      $doc.PreserveWhitespace = $true
      $doc.LoadXml($beforeXml)
      $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
      $page = $doc.DocumentElement
      $pageNs = $page.NamespaceURI
      if ($page.LocalName -ne 'Page' -or $pageNs -notin @(
        'http://schemas.microsoft.com/office/onenote/2007/onenote',
        'http://schemas.microsoft.com/office/onenote/2010/onenote',
        'http://schemas.microsoft.com/office/onenote/2013/onenote'
      )) { throw 'Unsupported OneNote page XML; nothing was appended.' }
      $ns.AddNamespace('one', $pageNs)

      $beforeIds = New-Object 'System.Collections.Generic.HashSet[string]'
      foreach ($ol in $page.SelectNodes('./one:Outline', $ns)) {
        $oid = $ol.GetAttribute('objectID')
        if ($oid) { [void]$beforeIds.Add($oid) }
      }

      $fragDoc = New-Object System.Xml.XmlDocument
      $fragDoc.PreserveWhitespace = $true
      # GetPageContent may return an older schema. Mixing namespaces makes
      # Outline/Position invisible to OneNote or puts the new attempt over the old one.
      $fragDoc.LoadXml($rawOutlineXml.Replace($ONE_NS, $pageNs))
      $importedOutline = $doc.ImportNode($fragDoc.DocumentElement, $true)
      [void]$page.AppendChild($importedOutline)

      [void]$one.UpdatePageContent($doc.OuterXml)

      $newOutline = $null
      # Wait for the assigned object ID, never append a second time on readback delay.
      for ($readAttempt = 0; $readAttempt -lt 4 -and -not $newOutline; $readAttempt++) {
        if ($readAttempt -gt 0) { Start-Sleep -Milliseconds 180 }
        $afterXml = Get-PageContent $one $targetPageId
        $afterDoc = New-Object System.Xml.XmlDocument
        $afterDoc.PreserveWhitespace = $true
        $afterDoc.LoadXml($afterXml)
        $afterNs = New-Object System.Xml.XmlNamespaceManager($afterDoc.NameTable)
        $afterNs.AddNamespace('one', $afterDoc.DocumentElement.NamespaceURI)
        foreach ($ol in $afterDoc.DocumentElement.SelectNodes('./one:Outline', $afterNs)) {
          $oid = $ol.GetAttribute('objectID')
          if ($oid -and -not $beforeIds.Contains($oid) -and
            (-not $marker -or $ol.InnerText.Contains($marker))) {
            $newOutline = $ol
            break
          }
        }
      }

      $newOutlineId = if ($newOutline) { [string]$newOutline.GetAttribute('objectID') } else { '' }
      $focusObjectId = $newOutlineId
      if ($newOutline) {
        $firstOe = $newOutline.SelectSingleNode('.//one:OE[@objectID]', $afterNs)
        if ($firstOe) {
          $oeId = [string]$firstOe.GetAttribute('objectID')
          if ($oeId) { $focusObjectId = $oeId }
        }
      }

      $objLink = $null
      if ($newOutlineId) {
        try {
          [void]$one.GetHyperlinkToObject($targetPageId, $newOutlineId, [ref]$objLink)
        } catch {
          $objLink = ''
        }
      }
      # Save the association before navigating. A focus failure must not cause
      # the caller to retry the write and create a duplicate attempt.
      $data = [ordered]@{
        id = $targetPageId
        outlineId = $newOutlineId
        focusObjectId = $focusObjectId
        objectUrl = [string]$objLink
        appended = [bool]$newOutlineId
      }
    }

    'scan_backups' {
      # open many .one files in one process and return their page lists.
      # NOTE: opening a local copy re-stamps both the guid prefix AND the object id,
      # so pages must be matched on (name, lastModifiedTime), never on id.
      $paths = @($params.paths)
      $result = @{}
      foreach ($p in $paths) {
        $rows = @()
        try {
          $oid = $null
          [void]$one.OpenHierarchy([string]$p, '', [ref]$oid, 0)
          if ($oid) {
            $hx = Get-Hierarchy $one ([string]$oid) $HS_PAGES
            foreach ($m in [regex]::Matches($hx, '<one:Page ID="([^"]+)" name="([^"]*)" dateTime="([^"]*)" lastModifiedTime="([^"]*)"')) {
              $rows += [ordered]@{
                id = $m.Groups[1].Value
                name = $m.Groups[2].Value
                dateTime = $m.Groups[3].Value
                lastModifiedTime = $m.Groups[4].Value
              }
            }
          }
        } catch { }
        $result[[string]$p] = @($rows)
      }
      $data = [ordered]@{ files = $result }
    }

    'parent' {
      $x = $null
      [void]$one.GetHierarchyParent([string]$params.objectId, [ref]$x)
      $data = [ordered]@{ parentId = [string]$x }
    }

    'close_notebook' {
      # CloseNotebook(bstrNotebookID) -- closes a notebook that was opened
      # from a local .one file, so it stops showing up in the hierarchy tree
      $oid = [string]$params.objectId
      [void]$one.CloseNotebook($oid)
      $data = [ordered]@{ objectId = $oid; closed = $true }
    }

    'sync' {
      [void]$one.SyncHierarchy([string]$params.id)
      $data = [ordered]@{ id = [string]$params.id; synced = $true }
    }

    'open_local' {
      $path = [string]$params.path
      $exe = [string]$params.exe
      if (-not $exe) { $exe = 'C:\Program Files\Microsoft Office\root\Office16\ONENOTE.EXE' }
      Start-Process -FilePath $exe -ArgumentList ('"' + $path + '"')
      Start-Sleep -Seconds ([int]$(if ($params.waitSeconds) { $params.waitSeconds } else { 8 }))
      $hier = Get-Hierarchy $one '' $HS_PAGES
      $tree = Get-HierarchyTree $hier
      $summary = @()
      foreach ($nb in $tree) {
        $summary += [ordered]@{
          name = $nb.name; path = $nb.path
          sections = $nb.sections.Count
          pages = (@($nb.sections | ForEach-Object { $_.pages.Count }) | Measure-Object -Sum).Sum
        }
      }
      $data = [ordered]@{ notebooks = @($summary) }
    }

    default { throw ("unknown op: " + $op) }
    }
  }

  Write-JsonFile $Response ([ordered]@{ ok = $true; data = $data })
}
catch {
  $msg = $_.Exception.Message
  if ($_.Exception.InnerException) { $msg = $msg + ' | inner: ' + $_.Exception.InnerException.Message }
  Write-JsonFile $Response ([ordered]@{ ok = $false; error = $msg })
  $exitCode = 1
}
finally {
  if ($null -ne $one) {
    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($one) } catch {}
  }
}
if ($exitCode -ne 0) { exit $exitCode }
