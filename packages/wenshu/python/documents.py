from pypdf import PdfReader, PdfWriter


def values(doc):
    return {k: str(v.get("/V", "")) for k, v in (doc.get_fields() or {}).items()}


def pdf_create(output, title, paragraphs):
    from html import escape

    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import Paragraph, SimpleDocTemplate

    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    blocks = []
    for i, line in enumerate([title, *paragraphs]):
        cjk = not line.isascii()
        style = ParagraphStyle(
            "body" if i else "title",
            fontName="STSong-Light"
            if cjk
            else ("Helvetica" if i else "Helvetica-Bold"),
            fontSize=12 if i else 24,
            leading=19 if i else 32,
            spaceAfter=16,
            wordWrap="CJK" if cjk else None,
        )
        blocks.append(Paragraph(escape(line).replace("\n", "<br/>"), style))
    SimpleDocTemplate(output, pagesize=A4, title=title).build(blocks)
    return {"pages": len(PdfReader(output).pages)}


def pdf_read(input, pages):
    import pdfplumber

    doc = PdfReader(input)
    with pdfplumber.open(input) as pdf:
        results = []
        for n in pages:
            p = pdf.pages[n - 1]
            results.append(
                {"number": n, "text": p.extract_text(), "tables": p.extract_tables()}
            )
    return {"pages": len(doc.pages), "fields": values(doc), "results": results}


def save(writer, output, count, expected):
    writer.write(output)
    doc = PdfReader(output)
    actual = values(doc)
    if len(doc.pages) != count or any(actual.get(k) != v for k, v in expected.items()):
        raise ValueError("PDF page or field verification failed")
    return {"pages": count, "fields": actual}


def pdf_fill(input, output, fields, fontSize=None):
    doc = PdfReader(input)
    known = doc.get_fields() or {}
    changes = {}
    for name, value in fields.items():
        if name not in known or known[name].get("/FT") != "/Tx":
            raise ValueError("Expected existing text field: " + name)
        changes[name] = (value, "/Helv", fontSize) if fontSize else value
    writer = PdfWriter(clone_from=doc)
    writer.update_page_form_field_values(None, changes, auto_regenerate=False)
    return save(writer, output, len(doc.pages), values(doc) | fields)


def pdf_merge(inputs, output):
    writer = PdfWriter()
    fields = {}
    count = 0
    for source in inputs:
        doc = PdfReader(source)
        current = values(doc)
        if current.keys() & fields.keys():
            raise ValueError("Duplicate form field names")
        fields.update(current)
        count += len(doc.pages)
        writer.append(doc)
    return save(writer, output, count, fields)


def pdf_split(input, output, pages):
    doc = PdfReader(input)
    writer = PdfWriter()
    writer.append(doc, pages=[i - 1 for i in pages])
    return save(writer, output, len(pages), {})
