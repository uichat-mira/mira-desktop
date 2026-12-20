"""Read-only SDK discovery and validation inside the worker's private directory."""

import sys
from importlib.metadata import version
from pathlib import Path


def wenshu_runtime():
    requirements = Path(__file__).parent.parent / "requirements.txt"
    packages = {}
    for line in requirements.read_text().splitlines():
        name, expected = line.split("==")
        actual = version(name)
        if actual != expected:
            raise ValueError(f"{name}: expected {expected}, found {actual}")
        packages[name] = actual
    return {"executable": sys.executable, "version": sys.version.split()[0], "packages": packages}


def stale_caches(source):
    from zipfile import ZipFile
    from convert import CALCULATED, parse
    from sheets import NS

    # convert() recalculates into calculated.xlsx, never into the supplied workbook.
    problems = []
    with ZipFile(source) as original, ZipFile(CALCULATED) as checked:
        for part in original.namelist():
            if not part.startswith("xl/worksheets/") or not part.endswith(".xml"):
                continue
            values = {
                c.get("r"): c for c in parse(original.read(part)).iter(NS + "c")
            }
            for formula in parse(checked.read(part)).iter(NS + "f"):
                cell = formula.getparent()
                ref = cell.get("r")
                old = values[ref]
                a, b = old.findtext(NS + "v"), cell.findtext(NS + "v")
                kind = cell.get("t", "n")
                same = a == b
                if kind == "n" and a and b:
                    same = float(a) == float(b)
                if not same or old.get("t", "n") != kind:
                    problems.append(f"{part}!{ref}: run xlsx_recalculate on a new copy")
                    if len(problems) == 20:
                        return problems
    return problems


def wenshu_validate(input):
    import pypdfium2 as pdf
    from convert import convert
    from slides import pptx_read

    ext = Path(input).suffix
    issues = []
    if ext == ".pptx":
        for page, slide in enumerate(pptx_read(input)["slides"], 1):
            for name in slide["outside"]:
                issues.append(f"Slide {page}: {name} outside slide bounds")
    data = input if ext == ".pdf" else convert(input)
    if ext == ".xlsx":
        issues.extend(stale_caches(input))
    with pdf.PdfDocument(data) as doc:
        if len(doc) == 0:
            raise ValueError("No pages")
        for i in range(len(doc)):
            page = doc[i]
            bitmap = page.render(scale=256 / max(page.get_size()))
            bitmap.close()
            page.close()
        return {
            "valid": not issues,
            "issues": issues[:20],
            "pages": len(doc),
            "visualReview": "Not assessed. Use page_preview with vision for overlap, clipping and typography.",
        }
