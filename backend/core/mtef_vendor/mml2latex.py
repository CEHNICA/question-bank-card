"""Direct MathML -> LaTeX conversion for mathtypejx output.

Pure-Python recursive converter (no Office MML2OMML.XSL, no pandoc needed),
tuned and verified against junior-high MathType formulas with KaTeX
(throwOnError=True) and side-by-side visual comparison against the original
OLE preview images.

Normalization helpers are adapted from mathtypejx/converter.py (MIT License,
https://github.com/a917470154/mathtypejx).
"""

from __future__ import annotations

import re

from lxml import etree

MATHML_NS = "http://www.w3.org/1998/Math/MathML"
_TOKEN_TAGS = {"mglyph", "mi", "mo", "mn", "ms", "mtext"}
_MATHML_TAGS = {
    "annotation",
    "annotation-xml",
    "maction",
    "maligngroup",
    "malignmark",
    "math",
    "menclose",
    "mfenced",
    "mfrac",
    "mglyph",
    "mi",
    "mlabeledtr",
    "mmultiscripts",
    "mn",
    "mo",
    "mover",
    "mpadded",
    "mphantom",
    "mprescripts",
    "mroot",
    "mrow",
    "ms",
    "mspace",
    "msqrt",
    "mstyle",
    "msub",
    "msubsup",
    "msup",
    "mtable",
    "mtd",
    "mtext",
    "mtr",
    "munder",
    "munderover",
    "none",
    "semantics",
}
_OPERATOR_CHARS = set("+-−=*/×÷±∓<>≤≥()[]{}|,.;:⋅·^_∈∉≈≠≡∝∞∑∏∫∮√")
_TOKEN_RE = re.compile(r"\d+(?:\.\d+)|[A-Za-zΑ-Ωα-ω]+|[^\s]")
_FUNCTION_NAMES = {"sin", "cos", "tan", "cot", "sec", "csc", "log", "ln", "lg", "lim", "max", "min"}

MML2TEX_MAP = {
    "−": "-",
    "–": "-",
    "×": r"\times ",
    "÷": r"\div ",
    "⋅": r"\cdot ",
    "·": r"\cdot ",
    "∗": r"\ast ",
    "∘": r"\circ ",
    "∵": r"\because ",
    "∴": r"\therefore ",
    "≤": r"\leqslant ",
    "⩽": r"\leqslant ",
    "≥": r"\geqslant ",
    "⩾": r"\geqslant ",
    "≠": r"\neq ",
    "≌": r"\cong ",
    "∽": r"\backsim ",
    "∼": r"\sim ",
    "≈": r"\approx ",
    "⊥": r"\perp ",
    "∥": r"\parallel ",
    "∠": r"\angle ",
    "△": r"\triangle ",
    "▉": r"\blacksquare ",
    "⊙": r"\odot ",
    "∈": r"\in ",
    "∉": r"\notin ",
    "⊂": r"\subset ",
    "⊆": r"\subseteq ",
    "∪": r"\cup ",
    "∩": r"\cap ",
    "∅": r"\varnothing ",
    "∞": r"\infty ",
    "±": r"\pm ",
    "∓": r"\mp ",
    "∑": r"\sum ",
    "∏": r"\prod ",
    "∫": r"\int ",
    "π": r"\pi ",
    "α": r"\alpha ",
    "β": r"\beta ",
    "γ": r"\gamma ",
    "δ": r"\delta ",
    "θ": r"\theta ",
    "λ": r"\lambda ",
    "μ": r"\mu ",
    "φ": r"\varphi ",
    "ω": r"\omega ",
    "ρ": r"\rho ",
    "η": r"\eta ",
    "°": r"^{\circ}",
    "′": r"\prime ",
    "″": r"\prime\prime ",
    "∶": ":",
    "…": r"\ldots ",
    "⋯": r"\cdots ",
    "{": r"\{",
    "}": r"\}",
    "、": r"\text{、}",
}
for _i, _c in enumerate("①②③④⑤⑥⑦⑧⑨⑩", start=1):
    MML2TEX_MAP[_c] = r"\text{%s}" % _c

_CMD_SPACE_RE = re.compile(
    r"\\(times|div|cdot|ast|circ|because|therefore|leqslant|geqslant|neq|cong|backsim|sim|approx"
    r"|perp|parallel|angle|triangle|blacksquare|odot|in|notin|subset|subseteq|cup|cap|varnothing"
    r"|infty|pm|mp|sum|prod|int|pi|alpha|beta|gamma|delta|theta|lambda|mu|varphi|omega|rho|eta"
    r"|ldots|cdots|prime)\s+(?![A-Za-z])"
)
_ACCENTS_OVER = {
    "‾": r"\overline",
    "¯": r"\overline",
    "–": r"\overline",
    "-": r"\overline",
    "→": r"\overrightarrow",
    "⟶": r"\overrightarrow",
    "⃗": r"\overrightarrow",
    "←": r"\overleftarrow",
    "^": r"\hat",
    "ˆ": r"\hat",
    "˜": r"\tilde",
    "~": r"\tilde",
    "˙": r"\dot",
    "¨": r"\ddot",
}
_FENCE_L = {"(": "(", "[": "[", "{": r"\{", "|": "|", "⟨": r"\langle"}
_FENCE_R = {")": ")", "]": "]", "}": r"\}", "|": "|", "⟩": r"\rangle"}


def _ltag(el) -> str:
    return el.tag.split("}")[-1] if isinstance(el.tag, str) else ""


def _classify_token(token: str) -> str:
    if re.fullmatch(r"\d+(?:\.\d+)?", token):
        return "mn"
    if all(ch in _OPERATOR_CHARS for ch in token):
        return "mo"
    if re.fullmatch(r"[A-Za-zΑ-Ωα-ω]+", token):
        return "mi"
    if len(token) == 1 and token.isalpha():
        return "mi"
    return "mtext"


def _text_to_tokens(text: str) -> list[etree._Element]:
    out = []
    for match in _TOKEN_RE.finditer(text):
        val = match.group(0)
        if not val.strip():
            continue
        el = etree.Element(f"{{{MATHML_NS}}}{_classify_token(val)}")
        el.text = val
        out.append(el)
    return out


def normalize_mathml(mathml: str) -> etree._Element | None:
    """Parse MathML string and normalize namespaces, bare text, empty degrees."""
    try:
        root = etree.fromstring(mathml.encode("utf-8"))
    except (etree.XMLSyntaxError, AttributeError):
        return None
    for elem in root.iter():
        if not isinstance(elem.tag, str):
            continue
        q = etree.QName(elem)
        if q.localname in _MATHML_TAGS and q.namespace != MATHML_NS:
            elem.tag = f"{{{MATHML_NS}}}{q.localname}"

    for elem in list(root.iter()):
        if not isinstance(elem.tag, str) or _ltag(elem) in _TOKEN_TAGS:
            continue
        if elem.text and elem.text.strip():
            toks = _text_to_tokens(elem.text)
            elem.text = None
            for idx, t in enumerate(toks):
                elem.insert(idx, t)
        child_index = 0
        while child_index < len(elem):
            child = elem[child_index]
            if child.tail and child.tail.strip():
                toks = _text_to_tokens(child.tail)
                child.tail = None
                for off, t in enumerate(toks):
                    elem.insert(child_index + 1 + off, t)
                child_index += len(toks)
            child_index += 1

    for mroot in list(root.iter()):
        if _ltag(mroot) != "mroot":
            continue
        ch = [c for c in mroot if isinstance(c.tag, str)]
        if ch and len(ch[0]) == 0 and not (ch[0].text or "").strip() and not ch[0].tail:
            msqrt = etree.Element(f"{{{MATHML_NS}}}msqrt")
            for child in ch[1:]:
                mroot.remove(child)
                msqrt.append(child)
            msqrt.tail = mroot.tail
            parent = mroot.getparent()
            if parent is not None:
                idx = list(parent).index(mroot)
                parent.remove(mroot)
                parent.insert(idx, msqrt)
    return root


def _tok_tex(text: str, is_mtext: bool = False, normal_variant: bool = False) -> str:
    if not text:
        return ""
    raw_stripped = text.strip()
    out = []
    for ch in text:
        if ch in (" ", "\u2009", "\u00a0"):
            out.append(" ")
        elif ch in MML2TEX_MAP:
            out.append(MML2TEX_MAP[ch])
        elif 0xE000 <= ord(ch) <= 0xF8FF or ord(ch) in (0x0305, 0x0332):
            continue
        elif ch in ("_", "%", "#", "&"):
            out.append("\\" + ch)
        else:
            out.append(ch)
    s = "".join(out)
    s = s.replace("．．．", r"\cdots ").replace("．", ".")
    s = re.sub(r"([\u4e00-\u9fff]+)", r"\\text{\1}", s)
    s = _CMD_SPACE_RE.sub(r"\\\1 ", s)

    # Units / roman labels: keep ASCII letter words upright in \mathrm{...}
    if (is_mtext or normal_variant) and raw_stripped:
        lower = raw_stripped.lower()
        if lower in _FUNCTION_NAMES:
            return "\\" + lower + " "
        # Wrap pure ASCII letter words (length >= 2) not already commands/text
        if re.fullmatch(r"[A-Za-z]{2,}", s.strip()):
            return r"\mathrm{%s}" % s.strip()
        if normal_variant and re.fullmatch(r"[A-Za-z0-9\.\s]+", raw_stripped):
            body = re.sub(r"([A-Za-z]{2,})", r"\\mathrm{\1}", s)
            return body
    return s


def _wrap_script_base(base: str) -> str:
    if base and ("^" in base or "_" in base) and not base.startswith("{"):
        return "{" + base + "}"
    return base


def _mtable_rows(el) -> list[str]:
    rows = []
    for tr in el:
        if _ltag(tr) in ("mtr", "mlabeledtr"):
            cells = [to_tex(td) for td in tr if _ltag(td) == "mtd"]
            rows.append(" & ".join(cells))
    return rows


def _find_mtable(node):
    for k in node.iter():
        if _ltag(k) == "mtable":
            return k
    return None


def to_tex(el) -> str:
    tag = _ltag(el)
    if tag in ("mi", "mn", "mo", "ms"):
        return _tok_tex(el.text or "", normal_variant=(el.get("mathvariant") == "normal"))
    if tag == "mtext":
        return _tok_tex(el.text or "", is_mtext=True)
    if tag == "mspace":
        return r"\; "
    if tag == "mfrac":
        ch = [to_tex(c) for c in el]
        return f"\\frac{{{ch[0] if ch else ''}}}{{{ch[1] if len(ch) > 1 else ''}}}"
    if tag == "msqrt":
        return f"\\sqrt{{{''.join(to_tex(c) for c in el)}}}"
    if tag == "mroot":
        ch = [to_tex(c) for c in el]
        if len(ch) < 2 or not ch[1].strip():
            return f"\\sqrt{{{ch[0]}}}"
        return f"\\sqrt[{ch[1]}]{{{ch[0]}}}"
    if tag == "msub":
        ch = [to_tex(c) for c in el]
        base = _wrap_script_base(ch[0])
        return f"{base}_{{{ch[1]}}}" if base else f"_{{{ch[1]}}}"
    if tag == "msup":
        ch = [to_tex(c) for c in el]
        base = _wrap_script_base(ch[0])
        sup = ch[1].strip()
        return f"{base}^{{{sup}}}"
    if tag == "msubsup":
        ch = [to_tex(c) for c in el]
        base = _wrap_script_base(ch[0])
        return f"{base}_{{{ch[1]}}}^{{{ch[2]}}}"
    if tag == "mover":
        ch = [to_tex(c) for c in el]
        base = ch[0]
        a_txt = el[1].text or "" if len(el) > 1 else ""
        if a_txt in ("_", "＿"):
            return f"\\underline{{{base}}}"
        cmd = _ACCENTS_OVER.get(a_txt)
        if cmd:
            return f"{cmd}{{{base}}}"
        return f"\\overbrace{{{base}}}"
    if tag == "munder":
        ch = [to_tex(c) for c in el]
        a_txt = el[1].text or "" if len(el) > 1 else ""
        if a_txt in ("_", "＿", "▁"):
            return f"\\underline{{{ch[0]}}}"
        return f"\\underbrace{{{ch[0]}}}"
    if tag == "munderover":
        ch = [to_tex(c) for c in el]
        return f"{ch[0]}_{{{ch[1]}}}^{{{ch[2]}}}"
    if tag == "mfenced":
        op = el.get("open", "(")
        cl = el.get("close", ")")
        sep = el.get("separators", ",")
        items = [to_tex(c) for c in el]
        inner = f" {sep} ".join(items)
        return f"\\left{_FENCE_L.get(op, op)}{inner}\\right{_FENCE_R.get(cl, cl)}"
    if tag == "mtable":
        rows = _mtable_rows(el)
        body = r" \\ ".join(rows)
        if el.get("rowopen") == "{":
            return r"\begin{cases} " + body + r" \end{cases}"
        return r"\begin{array}{l} " + body + r" \end{array}"
    if tag == "mrow":
        kids = [c for c in el if isinstance(c.tag, str)]
        has_close_brace = any(_ltag(c) == "mo" and (c.text or "").strip() == "}" for c in kids)
        mt = _find_mtable(el)
        if mt is not None and not has_close_brace and kids:
            first_lt = None
            for idx, c in enumerate(kids):
                if any(kk is mt for kk in c.iter()):
                    first_lt = idx
                    break
            before_ok = first_lt is not None and all(
                _ltag(kids[j]) == "mo" and (kids[j].text or "").strip() == "{" for j in range(first_lt)
            )
            after_ok = first_lt is not None and all(
                to_tex(kids[j]).strip() in ("", r"\;") for j in range(first_lt + 1, len(kids))
            )
            if first_lt is not None and before_ok and after_ok:
                rows = _mtable_rows(mt)
                return r"\begin{cases} " + r" \\ ".join(rows) + r" \end{cases}"
        parts = [to_tex(c) for c in kids]
        s = "".join(parts)
        s = s.replace(r"\\ \\", r"\\")
        return s
    return "".join(to_tex(c) for c in el if isinstance(c.tag, str))


_CJK_MERGE_RE = re.compile(r"\\text\{([\u4e00-\u9fffA-Za-z0-9]*)\}\\text\{([^{}]*)\}")


def clean_latex(s: str) -> str:
    s = s.strip()
    # Standalone \prime (not inside superscript braces) renders best as ASCII '
    s = s.replace(r"\prime\prime ", "@@PR2@@").replace(r"\prime\prime", "@@PR2@@")
    s = s.replace(r"\prime ", "@@PR1@@").replace(r"\prime", "@@PR1@@")
    # Restore inside superscript braces: {@@PR1@@} -> {\prime}
    s = re.sub(r"\{@@PR1@@\}", r"{\\prime}", s)
    s = re.sub(r"\{@@PR2@@\}", r"{\\prime\\prime}", s)
    s = s.replace("@@PR1@@", "'").replace("@@PR2@@", "''")

    for _ in range(4):
        new_s = _CJK_MERGE_RE.sub(r"\\text{\1\2}", s)
        if new_s == s:
            break
        s = new_s

    s = s.replace(r"\\ \\", r"\\")
    s = s.replace(" ^{\\circ}", "^{\\circ}")
    s = re.sub(r"\^\{\s*\}", "", s)
    s = re.sub(r"(\\[a-zA-Z]+)\s+(?=\})", r"\1", s)
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s


def mathml_to_latex(mathml: str) -> str | None:
    """Convert mathtypejx MathML string to KaTeX-compatible LaTeX body."""
    root = normalize_mathml(mathml)
    if root is None:
        return None
    tex = clean_latex(to_tex(root))
    return tex or None
