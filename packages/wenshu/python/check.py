"""Read-only dependency check. No user documents or package installation."""

import subprocess
import sys
from importlib.metadata import version
from pathlib import Path


def check():
    for line in (
        (Path(__file__).parent.parent / "requirements.txt").read_text().splitlines()
    ):
        name, expected = line.split("==")
        if version(name) != expected:
            return "dependencies"
    import docx
    import ironcalc
    import openpyxl
    import pdfplumber
    import pptx
    import pypdfium2
    from pypdf import PdfWriter
    from reportlab.pdfgen.canvas import Canvas

    model = ironcalc.UserModel("check")
    model.set_user_input(0, 1, 1, "=1+2")
    if model.get_cell_value(0, 1, 1) != 3:
        return "dependencies"
    docx.Document()
    openpyxl.Workbook().close()
    pptx.Presentation()
    PdfWriter().close()
    from io import BytesIO

    buffer = BytesIO()
    page = Canvas(buffer)
    page.drawString(72, 700, "WenShu")
    page.save()
    with pdfplumber.open(BytesIO(buffer.getvalue())) as parsed:
        if parsed.pages[0].extract_text() != "WenShu":
            return "dependencies"
    with pypdfium2.PdfDocument(buffer.getvalue()) as rendered:
        rendered[0].render(scale=0.1).to_pil()
    sys.path.insert(0, str(Path(__file__).parent))
    from convert import office_program

    exe = office_program()
    if not exe:
        return "libreoffice"
    try:
        check_version = subprocess.run(
            [exe, "--version"], capture_output=True, timeout=5, check=True
        )
        if b"LibreOffice" not in check_version.stdout:
            return "libreoffice"
    except subprocess.TimeoutExpired:
        return "timeout"
    except (OSError, subprocess.SubprocessError):
        return "libreoffice"
    return ""


if __name__ == "__main__":
    try:
        print(check())
    except (ImportError, OSError, ValueError):
        print("dependencies")
