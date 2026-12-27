"""Explicit public skill resources shared by the frozen bundle and release ZIP."""

from pathlib import Path

EXTRA_RESOURCES = (
    "agents/openai.yaml",
    "assets/logo.png",
    "scripts/book_structure_snapshot.py",
    "scripts/check_latex_stem.py",
    "scripts/cluster_candidates.py",
    "scripts/doubao_multiquestion_cards.py",
    "scripts/dump_sentences.py",
    "scripts/extract_frames.py",
    "scripts/figure_compare.py",
    "scripts/scan_questions.py",
    "scripts/slice_windows.py",
    "scripts/timeline.py",
    "scripts/verify_windows.py",
)


def skill_files(root: Path) -> list[Path]:
    files = {path for path in root.rglob("*.md") if path.is_file()}
    for name in EXTRA_RESOURCES:
        path = root / name
        if not path.is_file():
            raise FileNotFoundError(f"Missing maintained skill resource: {name}")
        files.add(path)
    return sorted(files)
