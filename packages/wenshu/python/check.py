"""Read-only dependency check. No user documents or package installation."""

from importlib.metadata import version
from pathlib import Path


def verified_packages():
    requirements = Path(__file__).parent.parent / "requirements.txt"
    packages = {}
    for line in requirements.read_text().splitlines():
        name, expected = line.split("==")
        actual = version(name)
        if actual != expected:
            raise ValueError(f"{name}: expected {expected}, found {actual}")
        packages[name] = actual
    return packages


def check():
    verified_packages()
    import docx
    import ironcalc
    import office2pdf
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
    document = docx.Document()
    document.add_paragraph("WenShu")
    source = BytesIO()
    document.save(source)
    converted = office2pdf.convert_bytes(source.getvalue(), "docx")
    with pypdfium2.PdfDocument(converted.pdf) as doc:
        if len(doc) != 1 or "WenShu" not in doc[0].get_textpage().get_text_bounded():
            return "dependencies"
    return ""


if __name__ == "__main__":
    try:
        print(check())
    except (ImportError, OSError, ValueError):
        print("dependencies")
