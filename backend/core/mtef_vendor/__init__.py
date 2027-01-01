"""Vendored MathType MTEF -> LaTeX bridge.

MTEF v3/v5 binary parsing & MTEF-to-MathML XSLT/font maps are adapted from the
MIT-licensed open-source project mathtypejx:
  https://github.com/a917470154/mathtypejx
  Copyright (c) 2026 a917470154 (see LICENSE.mathtypejx and NOTICE.mathtypejx).
Upstream ancestry includes jure/mathtype, jure/mathtype_to_mathml (MIT) and
transpect font maps (BSD-style; see mtef/xslt/xsl/fontmaps/LICENSE).

Local modifications:
  * No ``olefile`` dependency — callers pass raw MTEF bytes from their own OLE
    compound-file reader.
  * Compiled XSLT transform cached via ``functools.lru_cache``.
  * Direct pure-Python MathML -> LaTeX conversion (no Office MML2OMML.XSL or
    pandoc dependency).
"""

from __future__ import annotations

from functools import lru_cache

from .mml2latex import mathml_to_latex
from .mtef import mtef_stream_to_mathml

__all__ = ["mtef_bytes_to_latex"]


@lru_cache(maxsize=8192)
def mtef_bytes_to_latex(mtef_data: bytes) -> str | None:
    """Convert raw MTEF stream bytes (version byte at [0]) to LaTeX body."""
    if not isinstance(mtef_data, (bytes, bytearray)):
        return None
    mml = mtef_stream_to_mathml(bytes(mtef_data))
    if not mml:
        return None
    return mathml_to_latex(mml)
