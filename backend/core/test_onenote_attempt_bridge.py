"""运行真实 PowerShell 分支，替换 COM 为内存对象，不打开本机笔记。"""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from unittest import skipUnless

from django.test import SimpleTestCase

BRIDGE = Path(__file__).with_name("onenote_bridge.ps1")
SHELL = shutil.which("powershell") or shutil.which("pwsh")

HARNESS = r"""
param([string]$Bridge, [string]$Fixture)
$ErrorActionPreference = 'Stop'
$f = [IO.File]::ReadAllText($Fixture) | ConvertFrom-Json
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Bridge, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$switch = $ast.Find({param($n) $n -is [System.Management.Automation.Language.SwitchStatementAst] -and $n.Condition.Extent.Text -eq '$op'}, $true)
$clause = $switch.Clauses | Where-Object { $_.Item1.Value -eq $f.op }
$body = $clause.Item2.Extent.Text
$body = $body.Substring(1, $body.Length - 2)
$ONE_NS = 'http://schemas.microsoft.com/office/onenote/2013/onenote'
$params = $f.params
$script:Reads = 0
$script:Writes = @()
$script:Nav = @()
function Get-PageContent($one, $id) {
  $index = [Math]::Min($script:Reads, $f.snapshots.Count - 1)
  $script:Reads++
  return [string]$f.snapshots[$index]
}
function Has-VisibleOneNoteFrame { return $true }
function Show-OneNoteForeground { return $true }
function Set-OneNoteQuestionViewport($one, $pageId, [switch]$KeepScroll) {
  if ($f.failViewport) { throw 'fake viewport failure' }
  $script:KeepScroll = [bool]$KeepScroll
  return ($pageId -eq '{page}')
}
$one = New-Object PSObject
$one | Add-Member ScriptMethod UpdatePageContent {param($xml) $script:Writes += $xml}
$one | Add-Member ScriptMethod NavigateTo {
  param($id, $objectId)
  $script:Nav += [string]$objectId
  if ($objectId -and $f.failObjectNavigation) { throw 'fake object jump failed' }
}
$one | Add-Member ScriptMethod GetHyperlinkToObject {
  param($id, $objectId, $link)
  $link.Value = 'onenote:fake-object-' + $objectId
}
"""


@skipUnless(SHELL, "PowerShell required for native bridge fixture")
class OneNoteAttemptBridgeTests(SimpleTestCase):
    def invoke(self, op, params, snapshots=(), **options):
        with tempfile.TemporaryDirectory(prefix="qb-bridge-fixture-") as directory:
            folder = Path(directory)
            fixture = folder / "input.json"
            fixture.write_text(
                json.dumps({"op": op, "params": params, "snapshots": snapshots, **options}), encoding="utf-8"
            )
            # Dot-source the case body so $data remains visible for assertions.
            script = (
                HARNESS
                + r"""
. ([scriptblock]::Create($body))
@{data=$data; writes=@($script:Writes); nav=@($script:Nav); reads=$script:Reads; keep_scroll=$script:KeepScroll} | ConvertTo-Json -Depth 20 -Compress
"""
            )
            harness = folder / "harness.ps1"
            harness.write_text(script, encoding="utf-8")
            run = subprocess.run(
                [SHELL, "-NoProfile", "-NonInteractive", "-File", str(harness), str(BRIDGE), str(fixture)],
                capture_output=True,
                timeout=15,
            )
            self.assertEqual(run.returncode, 0, run.stderr.decode(errors="replace"))
            return json.loads(run.stdout)

    def test_page_navigation_applies_default_viewport_to_page_and_attempt_jumps(self):
        page = self.invoke("navigate", {"id": "{page}"})
        self.assertTrue(page["data"]["viewport_applied"])
        self.assertFalse(page["keep_scroll"])

        attempt = self.invoke("navigate", {"id": "{page}", "objectId": "{attempt}"})
        self.assertTrue(attempt["data"]["object_navigated"])
        self.assertTrue(attempt["data"]["viewport_applied"])
        self.assertTrue(attempt["keep_scroll"])

        partial = self.invoke("navigate", {"id": "{page}"}, failViewport=True)["data"]
        self.assertTrue(partial["navigated"])
        self.assertFalse(partial["viewport_applied"])

    @staticmethod
    def snapshots(year):
        ns = f"http://schemas.microsoft.com/office/onenote/{year}/onenote"
        old = (
            f'<one:Page xmlns:one="{ns}" ID="{{page}}">'
            '<one:Outline objectID="{old}"><one:OEChildren><one:OE><one:T>original note</one:T>'
            "</one:OE></one:OEChildren></one:Outline>"
            '<one:InkDrawing objectID="{ink}"/>'
        )
        new = (
            '<one:Outline objectID="{new}"><one:OEChildren><one:OE objectID="{oe}">'
            "<one:T><![CDATA[<b>fake attempt marker</b>]]></one:T></one:OE></one:OEChildren></one:Outline>"
            '<one:Outline objectID="{concurrent}"><one:OEChildren><one:OE><one:T>another writer</one:T>'
            "</one:OE></one:OEChildren></one:Outline>"
        )
        return old + "</one:Page>", old + new + "</one:Page>"

    def append(self, year=2013, delay=False, missing=False):
        before, after = self.snapshots(year)
        fragment = (
            '<one:Outline xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote">'
            '<one:Position x="900" y="86"/><one:OEChildren><one:OE>'
            "<one:T>fake attempt marker</one:T></one:OE></one:OEChildren></one:Outline>"
        )
        return self.invoke(
            "append_outline",
            {"pageId": "{page}", "outlineXml": fragment, "marker": "fake attempt marker"},
            [before, before if delay or missing else after, before if missing else after],
        )

    def test_append_preserves_ink_and_matches_new_object_in_all_schemas(self):
        for year in (2007, 2010, 2013):
            with self.subTest(year=year):
                result = self.append(year)
                self.assertTrue(result["data"]["appended"])
                self.assertEqual(result["data"]["outlineId"], "{new}")
                self.assertEqual(result["data"]["focusObjectId"], "{oe}")
                self.assertIn("fake-object-{new}", result["data"]["objectUrl"])
                self.assertEqual(len(result["writes"]), 1)
                self.assertIn('objectID="{ink}"', result["writes"][0])
                self.assertIn('x="900"', result["writes"][0])
                self.assertEqual(result["nav"], [])
                if year != 2013:
                    self.assertNotIn("/2013/onenote", result["writes"][0])

    def test_readback_delay_does_not_repeat_write(self):
        result = self.append(delay=True)
        self.assertEqual(result["data"]["outlineId"], "{new}")
        self.assertEqual(len(result["writes"]), 1)
        self.assertGreater(result["reads"], 2)

    def test_missing_id_does_not_claim_navigation_or_use_old_outline(self):
        result = self.append(missing=True)
        self.assertFalse(result["data"]["appended"])
        self.assertEqual(result["data"]["outlineId"], "")
        self.assertNotIn("navigated", result["data"])
        self.assertEqual(len(result["writes"]), 1)

    def test_failed_object_navigation_reports_page_fallback_truthfully(self):
        result = self.invoke("navigate", {"id": "{page}", "objectId": "{oe}"}, failObjectNavigation=True)
        self.assertFalse(result["data"]["object_navigated"])
        self.assertEqual(result["nav"], ["{oe}", ""])

    def test_successful_object_navigation_is_distinct_from_page_open(self):
        result = self.invoke("navigate", {"id": "{page}", "objectId": "{oe}"})
        self.assertTrue(result["data"]["object_navigated"])
        self.assertEqual(result["nav"], ["{oe}"])

    def _run_ps_functions(self, fn_names, body_script):
        with tempfile.TemporaryDirectory(prefix="qb-ps-fn-") as directory:
            harness = Path(directory) / "harness.ps1"
            names_literal = ",".join(f"'{name}'" for name in fn_names)
            script = (
                "param([string]$Bridge)\n"
                "$ErrorActionPreference = 'Stop'\n"
                "$utf8 = New-Object System.Text.UTF8Encoding($false)\n"
                "[Console]::OutputEncoding = $utf8\n"
                "$OutputEncoding = $utf8\n"
                "$tokens = $null; $errors = $null\n"
                "$ast = [System.Management.Automation.Language.Parser]::ParseFile($Bridge, [ref]$tokens, [ref]$errors)\n"
                "if ($errors.Count) { throw ($errors | Out-String) }\n"
                f"foreach ($fnName in @({names_literal})) {{\n"
                "  $fn = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fnName}, $true)\n"
                '  if (-not $fn) { throw "Missing $fnName" }\n'
                "  Invoke-Expression $fn.Extent.Text\n"
                "}\n"
                "$ONE_NS = 'http://schemas.microsoft.com/office/onenote/2013/onenote'\n"
                "$HS_SECTIONS = 3; $HS_PAGES = 4\n"
                "function Has-VisibleOneNoteFrame { return $true }\n"
                "function Show-OneNoteForeground { return $true }\n" + body_script
            )
            harness.write_text(script, encoding="utf-8-sig")
            run = subprocess.run(
                [
                    SHELL,
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(harness),
                    str(BRIDGE),
                ],
                capture_output=True,
                timeout=15,
            )
            self.assertEqual(run.returncode, 0, run.stderr.decode(errors="replace"))
            return json.loads(run.stdout.decode("utf-8"))

    def test_set_question_page_adapts_2010_namespace_and_keeps_position(self):
        """2010 分区建页不得混入 2013 命名空间或生成双 Title，且无默认 Outline 时应保留 Position/Size。"""
        body = r"""
$script:Written = ''
$one = New-Object PSObject
$one | Add-Member ScriptMethod CreateNewPage { param($s, $idOut) $idOut.Value = '{pg-2010}' }
$one | Add-Member ScriptMethod GetPageContent {
  param($id, $xmlOut)
  $xmlOut.Value = '<?xml version="1.0"?><one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2010/onenote" ID="' + $id + '"><one:Title><one:OE><one:T><![CDATA[]]></one:T></one:OE></one:Title></one:Page>'
}
$one | Add-Member ScriptMethod UpdatePageContent { param($xml) $script:Written = $xml }
$one | Add-Member ScriptMethod GetHyperlinkToObject { param($id, $o, $l) $l.Value = 'onenote:p2010' }

$raw = '<?xml version="1.0"?><one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="__QB_PAGE_ID__"><one:Title><one:OE><one:T><![CDATA[Q1]]></one:T></one:OE></one:Title><one:Outline><one:Position x="36.0" y="86.0" z="0"/><one:Size width="540.0" height="240.0" isSetByUser="true"/><one:OEChildren><one:OE><one:T><![CDATA[Body]]></one:T></one:OE></one:OEChildren></one:Outline></one:Page>'
$res = Set-OneNoteQuestionPage $one '{sec}' $raw '' -Light
@{ res = $res; xml = $script:Written } | ConvertTo-Json -Depth 6 -Compress
"""
        out = self._run_ps_functions(
            ["Invoke-OneNoteCom", "Get-PageContent", "Resolve-OneNoteNamespace", "Set-OneNoteQuestionPage"], body
        )
        written = out["xml"]
        self.assertIn("2010/onenote", written)
        self.assertNotIn("2013/onenote", written)
        self.assertEqual(written.count("<one:Title"), 1)
        self.assertIn("one:Position", written)
        self.assertIn('width="540.0"', written)

    def test_deleted_practice_section_recovers_while_readonly_still_throws(self):
        """已删进回收站的练习分区应自动重建新分区，仍处于活跃目录但只读的分区则报错阻止写入。"""
        body = r"""
$script:HierXml = ''
$script:CreatedSec = ''
$one = New-Object PSObject
$one | Add-Member ScriptMethod GetHierarchy { param($id, $scope, $x) $x.Value = $script:HierXml }
$one | Add-Member ScriptMethod OpenHierarchy {
  param($path, $rel, $idOut, $cft)
  $script:CreatedSec = $path
  $idOut.Value = '{sec-new}'
}

$script:HierXml = '<one:Notebooks xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote"><one:Notebook ID="{nb}" name="T"><one:SectionGroup ID="{bin}" name="OneNote_RecycleBin" isRecycleBin="true"><one:Section ID="{sec-old}" name="12-02 · 4 题" isInRecycleBin="true"/></one:SectionGroup><one:SectionGroup ID="{grp}" name="G"></one:SectionGroup></one:Notebook></one:Notebooks>'
$recovered = Get-OrCreatePracticeSection $one '{nb}' 'G' '12-02 · 4 题' '{sec-old}' '20261202-123456789abc'

$script:HierXml = '<one:Notebooks xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote"><one:Notebook ID="{nb}" name="T"><one:SectionGroup ID="{grp}" name="G"><one:Section ID="{sec-ro}" name="12-02 · 4 题" readOnly="true"/></one:SectionGroup></one:Notebook></one:Notebooks>'
$roErr = ''
try { [void](Get-OrCreatePracticeSection $one '{nb}' 'G' '12-02 · 4 题' '{sec-ro}' '') } catch { $roErr = $_.Exception.Message }

@{ recovered = $recovered; createdSec = $script:CreatedSec; roErr = $roErr } | ConvertTo-Json -Depth 6 -Compress
"""
        out = self._run_ps_functions(
            [
                "Invoke-OneNoteCom",
                "Get-Hierarchy",
                "Get-PageContent",
                "Test-OneNoteInRecycleBin",
                "Test-OneNoteContainerWritable",
                "Find-LegacyPracticeSection",
                "Get-OrCreatePracticeSection",
            ],
            body,
        )
        self.assertEqual(out["recovered"]["id"], "{sec-new}")
        self.assertIn("is missing or read-only", out["roErr"])

    def test_open_practice_pages_retries_transient_com_rpc_rejection(self):
        """连续建页遇到一次性 RPC_E_CALL_REJECTED (0x80010001) 时应自动重试，不丢题。"""
        body = r"""
$script:Attempts = 0
$script:Pages = @()
$script:PageXml = @{}
$one = New-Object PSObject
$one | Add-Member ScriptMethod GetHierarchy {
  param($id, $scope, $x)
  if ($scope -eq 3) {
    $x.Value = '<one:Notebooks xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote"><one:Notebook ID="{nb}" name="T"><one:SectionGroup ID="{grp}" name="G"><one:Section ID="{sec}" name="12-02 · 4 题"/></one:SectionGroup></one:Notebook></one:Notebooks>'
  } else {
    $ps = ($script:Pages | ForEach-Object { "<one:Page ID=""$_"" name=""p""/>" }) -join ''
    $x.Value = "<one:Section xmlns:one=""http://schemas.microsoft.com/office/onenote/2013/onenote"" ID=""$id"">$ps</one:Section>"
  }
}
$one | Add-Member ScriptMethod CreateNewPage {
  param($sec, $idOut)
  $script:Attempts++
  if ($script:Attempts -eq 2) { throw 'Exception calling CreateNewPage: 0x80010001 RPC_E_CALL_REJECTED' }
  $np = "{pg-$($script:Pages.Count + 1)}"
  $script:Pages += $np
  $script:PageXml[$np] = '<?xml version="1.0"?><one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="' + $np + '"><one:Title><one:OE><one:T><![CDATA[]]></one:T></one:OE></one:Title></one:Page>'
  $idOut.Value = $np
}
$one | Add-Member ScriptMethod GetPageContent { param($id, $x) $x.Value = $script:PageXml[$id] }
$one | Add-Member ScriptMethod UpdatePageContent { param($xml) }
$one | Add-Member ScriptMethod GetHyperlinkToObject { param($id, $o, $l) $l.Value = "onenote:$id" }
$one | Add-Member ScriptMethod UpdateHierarchy { param($xml) }
$one | Add-Member ScriptMethod NavigateTo { param($id) }

$items = @(1..4 | ForEach-Object {
  [pscustomobject]@{
    id = "00000000-0000-4000-8000-00000000000$_"
    practicePageId = ''; existingPageId = ''; needLink = $true
    pageXml = '<?xml version="1.0"?><one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="__QB_PAGE_ID__"><one:Title><one:OE><one:T><![CDATA[Q]]></one:T></one:OE></one:Title><one:Outline><one:OEChildren><one:OE><one:T><![CDATA[B]]></one:T></one:OE></one:OEChildren></one:Outline></one:Page>'
  }
})
$params = [pscustomobject]@{ notebookId = '{nb}'; group = 'G'; name = '12-02 · 4 题'; sectionId = '{sec}'; recoverPracticeId = ''; navigateFirst = $false; items = $items }
Open-PracticePages $one $params | ConvertTo-Json -Depth 10 -Compress
"""
        out = self._run_ps_functions(
            [
                "Invoke-OneNoteCom",
                "Get-Hierarchy",
                "Get-PageContent",
                "Resolve-OneNoteNamespace",
                "Set-OneNoteQuestionPage",
                "Test-OneNoteInRecycleBin",
                "Test-OneNoteContainerWritable",
                "Find-LegacyPracticeSection",
                "Get-OrCreatePracticeSection",
                "Get-PracticePages",
                "Set-PracticePageOrder",
                "Open-PracticePages",
            ],
            body,
        )
        self.assertEqual(len(out["pages"]), 4)
        self.assertEqual(out["errors"], [])

    def test_bridge_script_guards_com_ops_with_ensure_window(self):
        """practice_pages 与非静默 publish 之外的 COM 操作都应在无窗口时守护桌面窗口，防止无头挂死。"""
        text = BRIDGE.read_text(encoding="utf-8")
        self.assertIn("$op -ne 'publish'", text)
        self.assertIn("$op -eq 'practice_pages'", text)
        self.assertIn("Ensure-OneNoteWindow -TimeoutSeconds 12 -Silent:$silentPractice", text)
        self.assertIn("$op -eq 'ensure_ready'", text)
        self.assertIn("Initialize-OneNoteTarget", text)
        self.assertIn("$GraceSeconds = 60", text)
        self.assertNotIn("$ageSeconds -gt 2", text)
        self.assertIn("FindOneNoteVisibleWindow", text)

    def test_initialize_target_bootstraps_notebook_section_and_fallbacks(self):
        """无笔记本时应创建本机笔记本/分区；建不了再退到独立分区或未归档笔记。"""
        functions = [
            "Invoke-OneNoteCom",
            "Get-Hierarchy",
            "Test-OneNoteInRecycleBin",
            "Test-OneNoteContainerWritable",
            "Get-OneNoteNodeSummary",
            "Get-OneNoteNotebookNodes",
            "Get-OneNoteWritableSections",
            "Find-OneNoteSection",
            "New-OneNoteSection",
            "New-OneNoteNotebook",
            "Get-OneNoteUnfiledSection",
            "Initialize-OneNoteTarget",
        ]
        body = r"""
$script:Mode = $env:QB_BOOTSTRAP_MODE
$script:OpenCalls = @()
$script:RootXml = ''
$script:NotebookXml = '<one:Notebook xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="{nb-new}"><one:Section ID="{sec-default}" name="New Section" path="C:/fake/default.one"/></one:Notebook>'
$one = New-Object PSObject
$one | Add-Member ScriptMethod GetHierarchy {
  param($hid, $scope, $out)
  if ($hid -eq '') { $out.Value = $script:RootXml } else { $out.Value = $script:NotebookXml }
}
$one | Add-Member ScriptMethod OpenHierarchy {
  param($path, $relative, $out, $type)
  $script:OpenCalls += [ordered]@{ path = [string]$path; relative = [string]$relative; type = [int]$type }
  if ($script:Mode -eq 'create') {
    if ($type -eq 1) { $out.Value = '{nb-new}'; return }
    if ($type -eq 3) { $out.Value = '{sec-new}'; return }
  }
  if ($script:Mode -eq 'section') {
    if ($type -eq 1) { throw '0x80042006 notebook creation is not supported' }
    if ($type -eq 3) { $out.Value = '{standalone-sec}'; return }
  }
  if ($script:Mode -eq 'unfiled') {
    if ($type -eq 1) { throw '0x80042006 notebook creation is not supported' }
    if ($type -eq 3) { throw '0x80042006 section creation is not supported' }
    if ($type -eq 0) { $out.Value = '{unfiled-sec}'; return }
  }
  throw 'unexpected OpenHierarchy call'
}
$one | Add-Member ScriptMethod GetSpecialLocation { param($loc, $out) $out.Value = 'C:/fake/Unfiled Notes.one' }
$target = Join-Path ([IO.Path]::GetTempPath()) ('qb-bootstrap-' + [guid]::NewGuid().ToString('N'))
$result = Initialize-OneNoteTarget $one $target 'TiYouJu' 'TiYouJu' 'Unfiled Notes' ''
Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
@{ result = $result; calls = @($script:OpenCalls) } | ConvertTo-Json -Depth 8 -Compress
"""
        created = self._run_ps_functions_with_env(functions, body, QB_BOOTSTRAP_MODE="create")
        self.assertTrue(created["result"]["ready"])
        self.assertEqual(created["result"]["state"], "ready")
        self.assertTrue(created["result"]["created_notebook"])
        self.assertTrue(created["result"]["created_section"])
        self.assertEqual(created["result"]["notebook"]["id"], "{nb-new}")
        self.assertEqual(created["result"]["section"]["id"], "{sec-new}")
        self.assertIn(1, [call["type"] for call in created["calls"]])

        section = self._run_ps_functions_with_env(functions, body, QB_BOOTSTRAP_MODE="section")
        self.assertTrue(section["result"]["ready"])
        self.assertEqual(section["result"]["fallback"], "section")
        self.assertEqual(section["result"]["section"]["id"], "{standalone-sec}")
        self.assertEqual(section["result"]["notebook"]["id"], "")

        unfiled = self._run_ps_functions_with_env(functions, body, QB_BOOTSTRAP_MODE="unfiled")
        self.assertTrue(unfiled["result"]["ready"])
        self.assertEqual(unfiled["result"]["fallback"], "unfiled")
        self.assertEqual(unfiled["result"]["section"]["id"], "{unfiled-sec}")

    def test_full_page_view_is_idempotent_and_handles_null_current_window(self):
        functions = ("Invoke-OneNoteCom", "Find-OneNoteComWindow", "Enable-OneNoteFullPageView")
        body = r"""
function New-FakeWindow([long]$handle, [string]$pageId, [bool]$initial) {
  $state = @{ full = $initial; sets = 0 }
  $w = New-Object PSObject
  $w | Add-Member NoteProperty WindowHandle $handle
  $w | Add-Member NoteProperty CurrentPageId $pageId
  $w | Add-Member NoteProperty _state $state
  $w | Add-Member ScriptProperty FullPageView { return $this._state.full } {
    param($v)
    $this._state.sets++
    $this._state.full = [bool]$v
  }
  return $w
}

# 1. CurrentWindow is null -> falls back to matching WindowHandle in Windows collection, flips false -> true.
$wOther = New-FakeWindow 111 '{other}' $false
$wTarget = New-FakeWindow 222 '{page-a}' $false
$col1 = New-Object System.Collections.ArrayList
[void]$col1.Add($wOther)
[void]$col1.Add($wTarget)
$col1 | Add-Member NoteProperty CurrentWindow $null
$one1 = [pscustomobject]@{ Windows = $col1 }
$ok1 = Enable-OneNoteFullPageView $one1 ([IntPtr]222) '{page-a}'

# 2. Already FullPageView = true -> stays true with ZERO writes (never toggles off).
$wAlready = New-FakeWindow 333 '{page-b}' $true
$col2 = New-Object System.Collections.ArrayList
[void]$col2.Add($wAlready)
$col2 | Add-Member NoteProperty CurrentWindow $wAlready
$one2 = [pscustomobject]@{ Windows = $col2 }
$ok2 = Enable-OneNoteFullPageView $one2 ([IntPtr]333) '{page-b}'

# 3. Missing/null Windows collection -> safely returns false without throwing.
$one3 = [pscustomobject]@{ Windows = $null }
$ok3 = Enable-OneNoteFullPageView $one3 ([IntPtr]444) '{page-c}'

@{
  ok1 = [bool]$ok1
  target_full = [bool]$wTarget.FullPageView
  target_sets = [int]$wTarget._state.sets
  other_full = [bool]$wOther.FullPageView
  ok2 = [bool]$ok2
  already_full = [bool]$wAlready.FullPageView
  already_sets = [int]$wAlready._state.sets
  ok3 = [bool]$ok3
} | ConvertTo-Json -Compress
"""
        res = self._run_ps_functions(functions, body)
        self.assertTrue(res["ok1"])
        self.assertTrue(res["target_full"])
        self.assertEqual(res["target_sets"], 1)
        self.assertFalse(res["other_full"])
        self.assertTrue(res["ok2"])
        self.assertTrue(res["already_full"])
        self.assertEqual(res["already_sets"], 0)
        self.assertFalse(res["ok3"])

    def _run_ps_functions_with_env(self, fn_names, body_script, **env):
        previous = {key: os.environ.get(key) for key in env}
        try:
            os.environ.update({key: str(value) for key, value in env.items()})
            return self._run_ps_functions(fn_names, body_script)
        finally:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
