import shutil
from pathlib import Path
from zipfile import ZipFile

from convert import convert, parse
from lxml import etree as ET


def pptx_read(input):
    from pptx import Presentation

    deck = Presentation(input)
    pages = []
    for slide in deck.slides:
        outside = []
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                texts.append(shape.text)
            if None not in (shape.left, shape.top, shape.width, shape.height) and (
                min(shape.left, shape.top) < 0
                or shape.left + shape.width > deck.slide_width
                or shape.top + shape.height > deck.slide_height
            ):
                outside.append(shape.name)
        pages.append({"texts": texts, "objects": len(slide.shapes), "outside": outside})
    return {"slides": pages, "masters": len(deck.slide_masters)}


def pptx_replace(input, output, slide, target, replacement):
    from pptx import Presentation

    key = str(Presentation(input).slides[slide - 1].part.partname).lstrip("/")
    with ZipFile(input) as src, ZipFile(output, "w") as dest:
        xml = parse(src.read(key))
        nodes = xml.findall(
            ".//{http://schemas.openxmlformats.org/drawingml/2006/main}t"
        )
        if sum((n.text or "").count(target) for n in nodes) != 1:
            raise ValueError("Expected one match within a single text run")
        for n in nodes:
            if n.text:
                n.text = n.text.replace(target, replacement)
        for part in src.infolist():
            dest.writestr(
                part,
                ET.tostring(xml, encoding="UTF-8", xml_declaration=True)
                if part.filename == key
                else src.read(part),
            )
    return pptx_read(output)


def office_export(input, output):
    import pypdfium2 as pdf

    shutil.copyfile(convert(input, "pdf"), output)
    with pdf.PdfDocument(output) as doc:
        return {"pages": len(doc)}


def page_preview(input, output, page):
    import pypdfium2 as pdf

    source = input if Path(input).suffix == ".pdf" else str(convert(input, "pdf"))
    with pdf.PdfDocument(source) as doc:
        doc.init_forms()
        p = doc[page - 1]
        image = p.render(
            scale=min(2, 1600 / max(p.get_size())), draw_annots=True
        ).to_pil()
        image.save(output)
        return {"pages": len(doc), "width": image.width, "height": image.height}
