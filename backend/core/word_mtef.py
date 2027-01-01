"""Extract and convert MathType / Microsoft Equation 3.0 OLE objects (MTEF v3/v5) to LaTeX."""

from __future__ import annotations

import re
import struct
from functools import lru_cache

from .mtef_vendor import mtef_bytes_to_latex

_OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_FREESECT = 0xFFFFFFFF
_ENDOFCHAIN = 0xFFFFFFFE

_SYMBOL_FONT_MAP: dict[int, str] = {
    0x44: r"\Delta",
    0x47: r"\Gamma",
    0x4C: r"\Lambda",
    0x50: r"\Pi",
    0x51: r"\Theta",
    0x53: r"\Sigma",
    0x55: r"\Upsilon",
    0x57: r"\Omega",
    0x58: r"\Xi",
    0x59: r"\Psi",
    0x61: r"\alpha",
    0x62: r"\beta",
    0x63: r"\chi",
    0x64: r"\delta",
    0x65: r"\varepsilon",
    0x66: r"\varphi",
    0x67: r"\gamma",
    0x68: r"\eta",
    0x69: r"\iota",
    0x6A: r"\phi",
    0x6B: r"\kappa",
    0x6C: r"\lambda",
    0x6D: r"\mu",
    0x6E: r"\nu",
    0x6F: "o",
    0x70: r"\pi",
    0x71: r"\theta",
    0x72: r"\rho",
    0x73: r"\sigma",
    0x74: r"\tau",
    0x75: r"\upsilon",
    0x77: r"\omega",
    0x78: r"\xi",
    0x79: r"\psi",
    0x7A: r"\zeta",
    0xA2: "'",
    0xA3: r"\leqslant",
    0xA5: r"\infty",
    0xB0: r"^{\circ}",
    0xB1: r"\pm",
    0xB2: "''",
    0xB3: r"\geqslant",
    0xB4: r"\times",
    0xB5: r"\propto",
    0xB6: r"\partial",
    0xB7: r"\cdot",
    0xB8: r"\div",
    0xB9: r"\neq",
    0xBA: r"\equiv",
    0xBB: r"\approx",
    0xBC: r"\dots",
    0xC5: r"\oplus",
    0xC6: r"\varnothing",
    0xC7: r"\cap",
    0xC8: r"\cup",
    0xC9: r"\supset",
    0xCA: r"\supseteq",
    0xCB: r"\not\subset",
    0xCC: r"\subset",
    0xCD: r"\subseteq",
    0xCE: r"\in",
    0xCF: r"\notin",
    0xD0: r"\angle",
    0xD1: r"\nabla",
    0xD7: r"\cdot",
    0xD9: r"\wedge",
    0xDA: r"\vee",
    0xDB: r"\Leftrightarrow",
    0xDC: r"\Leftarrow",
    0xDE: r"\Rightarrow",
    0xAC: r"\leftarrow",
    0xAE: r"\to",
    0xAB: r"\leftrightarrow",
    0x22: r"\forall",
    0x24: r"\exists",
    0x5E: r"\perp",
    0xD6: r"\sqrt",
    0xE5: r"\sum",
    0xD5: r"\prod",
    0xF2: r"\int",
}

_MTEXTRA_MAP: dict[int, str] = {
    0x43: r"\cdots",
    0x4C: r"\ell",
    0x4F: r"\cdots",
    0x66: r"\overgroup",
    0x71: r"\triangle",
    0x72: r"\angle",
    0x7B: r"\parallel",
}

_EMBELL_MAP: dict[int, str] = {
    2: r"\dot",
    3: r"\ddot",
    4: r"\dddot",
    5: "'",
    6: "''",
    7: r"\backprime",
    8: r"\tilde",
    9: r"\hat",
    11: r"\vec",
    16: r"\bar",
    17: r"\underline",
    20: r"\overgroup",
    29: "'''",
}


def extract_ole_streams(data: bytes) -> dict[str, bytes]:
    """Extract named streams from an OLE2 Compound File Binary Format buffer."""
    if len(data) < 512 or data[:8] != _OLE_MAGIC:
        return {}
    try:
        sector_shift = struct.unpack_from("<H", data, 0x1E)[0]
        mini_shift = struct.unpack_from("<H", data, 0x20)[0]
        if sector_shift not in {9, 12} or mini_shift != 6:
            return {}
        sector_size = 1 << sector_shift
        mini_size = 1 << mini_shift
        first_dir_sect = struct.unpack_from("<I", data, 0x30)[0]
        mini_cutoff = struct.unpack_from("<I", data, 0x38)[0]
        first_minifat_sect = struct.unpack_from("<I", data, 0x3C)[0]
        num_minifat_sects = struct.unpack_from("<I", data, 0x40)[0]
        first_difat_sect = struct.unpack_from("<I", data, 0x44)[0]
        num_difat_sects = struct.unpack_from("<I", data, 0x48)[0]

        def sector_bytes(sec_id: int) -> bytes:
            offset = (sec_id + 1) * sector_size
            if offset < 0 or offset + sector_size > len(data):
                return b""
            return data[offset : offset + sector_size]

        difat = list(struct.unpack_from("<109I", data, 0x4C))
        cur_difat = first_difat_sect
        for _ in range(min(num_difat_sects, 1024)):
            if cur_difat >= _ENDOFCHAIN:
                break
            chunk = sector_bytes(cur_difat)
            if len(chunk) < sector_size:
                break
            entries = struct.unpack(f"<{sector_size // 4}I", chunk)
            difat.extend(entries[:-1])
            cur_difat = entries[-1]

        fat: list[int] = []
        for sec_id in difat:
            if sec_id >= _ENDOFCHAIN:
                continue
            chunk = sector_bytes(sec_id)
            if len(chunk) == sector_size:
                fat.extend(struct.unpack(f"<{sector_size // 4}I", chunk))

        def read_chain(start_sec: int, max_bytes: int | None = None) -> bytes:
            out = bytearray()
            cur = start_sec
            seen: set[int] = set()
            while cur < _ENDOFCHAIN and cur not in seen and cur < len(fat):
                seen.add(cur)
                block = sector_bytes(cur)
                if not block:
                    break
                out.extend(block)
                if max_bytes is not None and len(out) >= max_bytes:
                    return bytes(out[:max_bytes])
                cur = fat[cur]
            return bytes(out)

        dir_bytes = read_chain(first_dir_sect)
        minifat_bytes = (
            read_chain(first_minifat_sect) if num_minifat_sects and first_minifat_sect < _ENDOFCHAIN else b""
        )
        minifat = list(struct.unpack(f"<{len(minifat_bytes) // 4}I", minifat_bytes)) if len(minifat_bytes) >= 4 else []

        root_stream = b""
        if len(dir_bytes) >= 128:
            root_start = struct.unpack_from("<I", dir_bytes, 0x74)[0]
            root_size = (
                struct.unpack_from("<Q", dir_bytes, 0x78)[0]
                if sector_shift == 12
                else struct.unpack_from("<I", dir_bytes, 0x78)[0]
            )
            if root_start < _ENDOFCHAIN and root_size > 0:
                root_stream = read_chain(root_start, int(root_size))

        def read_mini_chain(start_sec: int, size: int) -> bytes:
            out = bytearray()
            cur = start_sec
            seen: set[int] = set()
            while cur < _ENDOFCHAIN and cur not in seen and len(out) < size:
                seen.add(cur)
                off = cur * mini_size
                if off + mini_size > len(root_stream):
                    break
                out.extend(root_stream[off : off + mini_size])
                cur = minifat[cur] if cur < len(minifat) else _ENDOFCHAIN
            return bytes(out[:size])

        streams: dict[str, bytes] = {}
        for pos in range(0, len(dir_bytes) - 127, 128):
            entry = dir_bytes[pos : pos + 128]
            name_len = struct.unpack_from("<H", entry, 0x40)[0]
            obj_type = entry[0x42]
            if obj_type != 2 or name_len < 2 or name_len > 64:
                continue
            name = entry[: name_len - 2].decode("utf-16-le", errors="ignore")
            start_sec = struct.unpack_from("<I", entry, 0x74)[0]
            size = (
                struct.unpack_from("<Q", entry, 0x78)[0]
                if sector_shift == 12
                else struct.unpack_from("<I", entry, 0x78)[0]
            )
            if size == 0 or size > 32 * 1024 * 1024:
                streams[name] = b""
            elif size < mini_cutoff and root_stream:
                streams[name] = read_mini_chain(start_sec, int(size))
            else:
                streams[name] = read_chain(start_sec, int(size))
        return streams
    except Exception:
        return {}


def _plausible_latex(latex: str) -> bool:
    """Gate for auto-converted MTEF.

    Real-world Equation 3.0 / MathType streams hit parser gaps and can yield
    *non-empty but wrong* LaTeX (empty fences, dangling scripts, mojibake).
    Such output is worse than keeping the original preview image, so reject
    anything carrying an unambiguous corruption signal. When in doubt, reject:
    the caller falls back to the formula image plus a manual-check flag.
    """
    s = (latex or "").strip()
    if not s:
        return False
    # Bare Latin-Extended / combining marks are typical mis-decoded private
    # glyphs; legitimate symbols are emitted as LaTeX commands, not raw chars.
    if any(0x80 <= ord(c) <= 0x036F for c in s):
        return False
    # Dangling script with its base lost: a complete equation never starts with _ or ^.
    # Exception: a standalone degree symbol converted as ^{\circ} is a valid glyph.
    if re.match(r"^[_^]", s) and s != r"^{\circ}":
        return False
    # Unbalanced braces indicate a desynced template parse.
    if s.count("{") != s.count("}"):
        return False
    # Empty numerator/denominator.
    if re.search(r"\\frac\s*\{\s*\}", s):
        return False
    if re.search(r"\\frac\s*\{[^{}]*\}\s*\{\s*\}", s):
        return False
    # Fence pair with no content at all, e.g. \left(\right), \left| \right|.
    for m in re.finditer(r"\\left\s*[.\S](.*?)\\right\s*[.\S]", s, re.S):
        body = m.group(1)
        if not re.search(r"[A-Za-z0-9\u4e00-\u9fff]|\\[A-Za-z]+", body):
            return False
    # Standalone comparison operators (>, <, =) are valid standalone math tokens.
    if s in (">", "<", "="):
        return True
    # A lone empty bracket shell such as "()" / "[]". Require actual content
    # (letters, digits, CJK or a LaTeX command); note ``\left`` inside a character
    # class would leak letters ``l,e,f,t,r,i,g,h`` into the class.
    return bool(re.search(r"[A-Za-z0-9\u4e00-\u9fff]|\\[A-Za-z]+", s))

def mtef_to_latex(mtef: bytes) -> str | None:
    """Convert raw MTEF stream bytes (version 3 or 5) to LaTeX, or None on failure."""
    if not isinstance(mtef, (bytes, bytearray)) or len(mtef) < 6:
        return None
    if mtef[0] not in (3, 5):
        return None
    try:
        latex = mtef_bytes_to_latex(bytes(mtef))
    except Exception:
        return None
    if not _plausible_latex(latex):
        return None
    return latex.strip() if latex else None


def _extract_mtef_from_equation_stream(eq_native: bytes) -> bytes | None:
    if len(eq_native) < 28:
        return None
    cb_hdr = struct.unpack_from("<H", eq_native, 0)[0]
    cb_object = struct.unpack_from("<I", eq_native, 8)[0]
    if cb_hdr == 28:
        data = eq_native[28:]
        if 0 < cb_object <= len(data):
            data = data[:cb_object]
    elif 4 <= cb_hdr <= len(eq_native):
        data = eq_native[cb_hdr:]
    else:
        return None
    return data if len(data) >= 6 else None


@lru_cache(maxsize=8192)
def ole_equation_to_latex(ole_bytes: bytes) -> str | None:
    """Convert an embedded Equation/MathType OLE binary to LaTeX, or None to keep image.

    Uses the vendored mathtypejx MTEF v3/v5 parser (pure Python + XSLT, MIT).
    Results are cached per-process so repeated formula objects are converted once.
    """
    if not isinstance(ole_bytes, bytes) or len(ole_bytes) < 64:
        return None
    streams = extract_ole_streams(ole_bytes)
    eq_native = None
    for name in ("Equation Native", "EquationNative", "Equation"):
        if streams.get(name):
            eq_native = streams[name]
            break
    if not eq_native:
        return None
    mtef_data = _extract_mtef_from_equation_stream(eq_native)
    if mtef_data is None:
        return None
    return mtef_to_latex(mtef_data)
