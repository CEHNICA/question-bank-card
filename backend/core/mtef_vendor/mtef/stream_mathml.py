"""Stream-level MTEF -> MathML bridge (no olefile dependency, cached XSLT).

Adapted from mathtypejx (MIT) ``mtef/mathml.py``:
  https://github.com/a917470154/mathtypejx
Differences from upstream:
  * Accepts raw ``mtef_data`` (already extracted from the OLE ``Equation Native``
    stream and stripped of the 28-byte EQNOLEFILEHDR), so our pure-Python OLE
    container reader stays the only OLE parser.
  * Caches the compiled lxml XSLT in a ``functools.lru_cache`` instead of parsing
    and compiling ~20 XSL files + font maps on every formula.
"""

from __future__ import annotations

import re
import sys
from functools import lru_cache
from pathlib import Path

from lxml import etree

from .stream import ByteStream


def _resolve_xslt_dir() -> Path:
    frozen = getattr(sys, "_MEIPASS", None)
    if frozen:
        bundled = Path(frozen) / "backend" / "core" / "mtef_vendor" / "mtef" / "xslt"
        if (bundled / "transform.xsl").is_file():
            return bundled
    return Path(__file__).resolve().parent / "xslt"


_XSLT_DIR = _resolve_xslt_dir()
MATHML_NS = "http://www.w3.org/1998/Math/MathML"


@lru_cache(maxsize=1)
def _get_transform() -> etree.XSLT:
    transform_xsl = _XSLT_DIR / "transform.xsl"
    return etree.XSLT(etree.parse(str(transform_xsl)))


def _skip_stream_header(stream: ByteStream, ver: int) -> None:
    stream.uint8()  # version
    stream.uint8()  # platform
    stream.uint8()  # product
    stream.uint8()  # product_version
    stream.uint8()  # product_subversion
    if ver == 5:
        for _ in range(64):
            if stream.uint8() == 0:
                break
        stream.uint8()  # equation_options


def mtef_stream_to_mathml(mtef_data: bytes) -> str | None:
    """Convert raw MTEF bytes (starting with version byte 3 or 5) to MathML."""
    if not isinstance(mtef_data, (bytes, bytearray)) or len(mtef_data) < 6:
        return None
    ver = mtef_data[0]
    if ver not in (3, 5):
        return None

    try:
        stream = ByteStream(bytes(mtef_data))
        _skip_stream_header(stream, ver)
        eq = None
        try:
            if ver == 5:
                from .records5 import parse_equation

                eq = parse_equation(stream)
            else:
                from .records3 import parse_equation_v3

                eq = parse_equation_v3(stream)
        except Exception:
            try:
                stream = ByteStream(bytes(mtef_data))
                _skip_stream_header(stream, 5 if ver == 3 else 3)
                if ver == 5:
                    from .records3 import parse_equation_v3

                    eq = parse_equation_v3(stream)
                else:
                    from .records5 import parse_equation

                    eq = parse_equation(stream)
            except Exception:
                return None

        if eq is None:
            return None
        eq.setdefault("mtef_version", ver)

        from .builder import build_mtef_xml
        from .chars import replace as chars_replace
        from .mover import move as mover_move

        xml_root = build_mtef_xml(eq)
        mover_move(xml_root)
        chars_replace(xml_root)

        result_tree = _get_transform()(xml_root)
        mathml = etree.tostring(result_tree, encoding="unicode", pretty_print=False)
        if not mathml.strip():
            return None
    except Exception:
        return None

    try:
        cleaned = re.sub(r"<\?xml[^?]*\?>", "", mathml).strip()
        out_root = etree.fromstring(cleaned.encode("utf-8"))
        for elem in out_root.iter():
            tag = elem.tag
            if not isinstance(tag, str):
                continue
            if "}" in tag:
                elem.tag = tag.split("}", 1)[1]
            for attr in list(elem.attrib):
                if attr == "xmlns":
                    val = elem.attrib[attr]
                    if val == "" or (elem is not out_root and val == MATHML_NS):
                        del elem.attrib[attr]
                elif attr.startswith("xmlns:"):
                    del elem.attrib[attr]
        out_root.attrib["xmlns"] = MATHML_NS
        result = etree.tostring(out_root, encoding="unicode", pretty_print=False)
        if "xmlns=" not in result:
            result = result.replace("<math ", f'<math xmlns="{MATHML_NS}" ', 1)
            result = result.replace("<math>", f'<math xmlns="{MATHML_NS}">', 1)
        return result
    except Exception:
        return mathml
