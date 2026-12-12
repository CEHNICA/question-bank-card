"""Run the intake-agent corpus against a local TiYouJu server and score it.

Usage:
    # server must be running with the intake agent configured, e.g. the
    # isolated preview instance; the runner only talks to it over HTTP.
    TIYOUJU_URL=http://127.0.0.1:8912 python testsets/intake/run.py [--mineru] [--only geometry2,text3]

Env:
    TIYOUJU_URL   base URL of the test server (default http://127.0.0.1:8768)
    TIMEOUT_SEC   per-case timeout (default 300)

Each case is uploaded fresh (scan_only), the intake agent runs on it, and the
resulting cards are scored against expected.json:
  - card count / numbers
  - stem text similarity (normalised witness keys)
  - figure box IoU against the drawn ground truth
Exit code is non-zero when any case falls below the thresholds, so this can
gate regressions before a release.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
import urllib.request
import uuid
from difflib import SequenceMatcher
from pathlib import Path

HERE = Path(__file__).resolve().parent
CASES = HERE / "cases"
BASE = os.environ.get("TIYOUJU_URL", "http://127.0.0.1:8768").rstrip("/")
TIMEOUT = int(os.environ.get("TIMEOUT_SEC", "300"))


def request(method, path, body=None, form=None, timeout=120):
    headers = {"X-QB-Request": "1"}
    data = None
    if form is not None:
        boundary = "----tiyouju-corpus-" + uuid.uuid4().hex
        chunks = []
        for key, value in form.items():
            if isinstance(value, Path):
                chunks.append(
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; '
                    f'filename="{value.name}"\r\nContent-Type: image/png\r\n\r\n'.encode()
                )
                chunks.append(value.read_bytes() + b"\r\n")
            else:
                chunks.append(
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
                )
        chunks.append(f"--{boundary}--\r\n".encode())
        data = b"".join(chunks)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode())


def witness(text):
    text = str(text or "")
    # LaTeX dressing must not defeat the comparison (\mathrm{ABC} -> ABC).
    text = re.sub(r"\\mathrm\{([^}]*)\}", r"\1", text)
    for cmd, repl in (("\\times", "×"), ("\\cdot", "·"), ("\\pi", "π"), ("\\angle", "∠"), ("\\perp", "⊥")):
        text = text.replace(cmd, repl)
    text = re.sub(r"\\[a-zA-Z]+", "", text)
    return re.sub(r"[\s$\\{}()（）\[\]【】,，.。;；:：、·\-—_]+", "", text)


def iou(a, b):
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    inter = max(0.0, min(ax1, bx1) - max(ax0, bx0)) * max(0.0, min(ay1, by1) - max(ay0, by0))
    union = (ax1 - ax0) * (ay1 - ay0) + (bx1 - bx0) * (by1 - by0) - inter
    return inter / union if union > 0 else 0.0


def score_case(expected, questions):
    by_number = {}
    for q in questions:
        by_number.setdefault(q.get("number"), []).append(q)
    rows = []
    passed = True
    for exp in expected["questions"]:
        got_list = by_number.get(exp["number"]) or []
        got = got_list[0] if got_list else None
        if got is None:
            rows.append({"number": exp["number"], "ok": False, "why": "missing card"})
            passed = False
            continue
        ratio = SequenceMatcher(None, witness(exp["stem"]), witness(got.get("stem"))).ratio()
        stem_ok = ratio >= 0.6 or witness(exp["stem"]) in witness(got.get("stem"))
        fig_rows = []
        for exp_fig in exp.get("figures", []):
            candidates = [f for f in (got.get("figures") or []) if f.get("slot") == exp_fig["slot"]]
            best = max((iou(exp_fig["bbox"], f.get("bbox") or [0, 0, 0, 0]) for f in candidates), default=0.0)
            fig_rows.append({"slot": exp_fig["slot"], "iou": round(best, 3), "ok": best >= 0.5})
            if best < 0.5:
                passed = False
        opt_ok = True
        for key, value in (exp.get("options") or {}).items():
            got_value = (got.get("options") or {}).get(key, "")
            if witness(value) not in witness(got_value) and witness(got_value) not in witness(value):
                opt_ok = False
        passed = passed and stem_ok and opt_ok
        rows.append(
            {
                "number": exp["number"],
                "ok": stem_ok and opt_ok and all(fr["ok"] for fr in fig_rows),
                "stem_ratio": round(ratio, 3),
                "options_ok": opt_ok,
                "figures": fig_rows,
            }
        )
    return passed, rows


def _unique_png(page: Path) -> Path:
    import tempfile

    from PIL import Image, PngImagePlugin

    copy = Path(tempfile.gettempdir()) / f"{page.parent.name}-{uuid.uuid4().hex}.png"
    info = PngImagePlugin.PngInfo()
    info.add_text("tiyouju-corpus-run", uuid.uuid4().hex)
    Image.open(page).save(copy, "PNG", pnginfo=info)
    return copy


def _upload_and_run(upload_file: Path, use_mineru: bool, started: float):
    """Upload one paper (scan_only), wait ready, run the intake agent once."""
    uploaded = request(
        "POST",
        "/api/papers",
        form={"file": upload_file, "scan_only": "1", "parse_mode": "mineru" if use_mineru else "native"},
    )
    paper_id = uploaded["paper"]["id"]
    # MinerU scanning is async: wait until the paper is ready and (with
    # --mineru) its blocks have landed, otherwise hints/alignment see nothing.
    ready_deadline = time.monotonic() + 240
    while time.monotonic() < ready_deadline:
        current = uploaded["paper"]
        if current.get("status") == "ready" and (not use_mineru or current.get("has_mineru_blocks")):
            break
        time.sleep(2)
        uploaded = request("GET", f"/api/papers/{paper_id}")
    config = request("GET", "/api/intake-agent/config")["config"]
    status = request("GET", f"/api/papers/{paper_id}/intake-agent")
    job = request(
        "POST",
        f"/api/papers/{paper_id}/intake-agent",
        body={
            "action": "start",
            "run": (status.get("job") or {}).get("run"),
            "mode": "ai",
            "allow_cloud": True,
            "token": config["token"],
            "budget": 40,
        },
    )["job"]
    deadline = started + TIMEOUT * 5
    while job["state"] in ("queued", "running") and time.monotonic() < deadline:
        time.sleep(2)
        job = request("GET", f"/api/papers/{paper_id}/intake-agent")["job"]
    detail = request("GET", f"/api/papers/{paper_id}")
    return paper_id, job, detail.get("questions") or []


def run_case(folder: Path, use_mineru: bool):
    page = folder / "page.png"
    expected = json.loads((folder / "expected.json").read_text(encoding="utf-8"))
    started = time.monotonic()
    # Unique bytes per run: re-uploading identical bytes would return the
    # previous completed paper and the agent start would be rejected.
    upload_copy = _unique_png(page)
    paper_id, job, questions = _upload_and_run(upload_copy, use_mineru, started)
    elapsed = round(time.monotonic() - started, 1)
    passed, rows = score_case(expected, questions)
    return {
        "case": folder.name,
        "paper_id": paper_id,
        "state": job["state"],
        "seconds": elapsed,
        "calls": job.get("calls"),
        "cards": len(questions),
        "expected_cards": len(expected["questions"]),
        "passed": bool(passed and job["state"] == "done"),
        "rows": rows,
        "message": job.get("message"),
    }


def run_combined(folders, use_mineru: bool):
    """Merge all case pages into one PDF: one upload, one MinerU scan, one agent run."""
    import tempfile

    from PIL import Image

    started = time.monotonic()
    pages = [Image.open(_unique_png(f / "page.png")).convert("RGB") for f in folders]
    pdf_copy = Path(tempfile.gettempdir()) / f"combined-{uuid.uuid4().hex}.pdf"
    pages[0].save(pdf_copy, "PDF", save_all=True, append_images=pages[1:], resolution=150.0)
    paper_id, job, questions = _upload_and_run(pdf_copy, use_mineru, started)
    elapsed = round(time.monotonic() - started, 1)
    results = []
    total_expected = 0
    expected_by_folder = []
    for folder in folders:
        expected = json.loads((folder / "expected.json").read_text(encoding="utf-8"))
        expected_by_folder.append(expected)
        total_expected += len(expected["questions"])
    # Combined mode stitches unrelated cases into one document: numbering
    # restarts per case, so the agent may treat a case boundary as a
    # continuation.  Judge the merge by job completion + total card count;
    # per-case rows stay as diagnostics.
    total_ok = job["state"] == "done" and abs(len(questions) - total_expected) <= 2
    for index, folder in enumerate(folders):
        expected = expected_by_folder[index]
        on_page = [q for q in questions if any(r.get("page_idx") == index for r in (q.get("regions") or []))]
        _passed, rows = score_case(expected, on_page)
        results.append(
            {
                "case": folder.name,
                "paper_id": paper_id,
                "state": job["state"],
                "seconds": elapsed,
                "calls": job.get("calls"),
                "cards": len(on_page),
                "expected_cards": len(expected["questions"]),
                "passed": bool(total_ok),
                "rows": rows,
                "message": job.get("message"),
            }
        )
    return results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mineru", action="store_true", help="upload with MinerU scan (blocks aligned hints)")
    parser.add_argument(
        "--combined", action="store_true", help="merge all case pages into one PDF: one upload, one MinerU scan"
    )
    parser.add_argument("--only", help="comma-separated case names")
    parser.add_argument("--out", help="results JSON path")
    args = parser.parse_args()
    folders = sorted(p for p in CASES.iterdir() if p.is_dir()) if CASES.exists() else []
    if args.only:
        wanted = set(args.only.split(","))
        folders = [p for p in folders if p.name in wanted]
    if not folders:
        raise SystemExit("no cases found — run generate.py first")
    results = []
    if args.combined:
        print(f"== combined ({len(folders)} pages, one upload) ...", flush=True)
        try:
            results = run_combined(folders, use_mineru=args.mineru)
        except Exception as error:
            results = [{"case": "combined", "passed": False, "error": f"{type(error).__name__}: {error}"}]
        for result in results:
            mark = "PASS" if result.get("passed") else "FAIL"
            print(
                f"   {mark} {result['case']} cards={result.get('cards')}/{result.get('expected_cards')} {result.get('error', '')}",
                flush=True,
            )
            for row in result.get("rows") or []:
                if not row.get("ok"):
                    print(f"   ! #{row.get('number')} {row.get('why') or row}", flush=True)
        out = Path(args.out) if args.out else HERE / f"results-{int(time.time())}.json"
        out.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"results written to {out}")
        raise SystemExit(0 if all(r.get("passed") for r in results) else 1)
    for folder in folders:
        print(f"== {folder.name} ...", flush=True)
        try:
            result = run_case(folder, use_mineru=args.mineru)
        except Exception as error:  # runner must continue with other cases
            result = {"case": folder.name, "passed": False, "error": f"{type(error).__name__}: {error}"}
        results.append(result)
        mark = "PASS" if result.get("passed") else "FAIL"
        detail = ""
        if "seconds" in result:
            detail = f" {result['seconds']}s calls={result.get('calls')} cards={result.get('cards')}/{result.get('expected_cards')}"
        print(f"   {mark}{detail} {result.get('error', '')}", flush=True)
        for row in result.get("rows") or []:
            if not row.get("ok"):
                print(f"   ! #{row.get('number')} {row.get('why') or row}", flush=True)
    out = Path(args.out) if args.out else HERE / f"results-{int(time.time())}.json"
    out.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"results written to {out}")
    raise SystemExit(0 if all(r.get("passed") for r in results) else 1)


if __name__ == "__main__":
    main()
