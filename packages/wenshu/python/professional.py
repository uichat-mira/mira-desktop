"""Read-only SDK discovery and validation inside the worker's private directory."""

import sys
from pathlib import Path

from check import verified_packages


def wenshu_runtime():
    return {
        "executable": sys.executable,
        "version": sys.version.split()[0],
        "packages": verified_packages(),
    }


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
    data = input if ext == ".pdf" else convert(input, cache_issues=issues)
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
