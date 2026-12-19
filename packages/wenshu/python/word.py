from copy import deepcopy
from datetime import datetime, timezone
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches
from docx.text.run import Run


def docx_read(input):
    doc = Document(input)
    root = doc.element
    return dict(paragraphs=["".join(p._p.xpath(".//w:t/text()")) for p in doc.paragraphs],
                pictures=len(doc.inline_shapes), comments=len(doc.comments),
                insertions=len(root.xpath(".//w:ins")), deletions=len(root.xpath(".//w:del")))


def docx_create(output, title, sections, image=None, contents=False):
    doc = Document()
    doc.add_heading(title, 0)
    if contents:
        toc = OxmlElement("w:fldSimple")
        toc.set(qn("w:instr"), r'TOC \o "1-3" \h')
        toc.set(qn("w:dirty"), "true")
        doc.add_paragraph()._p.append(toc)
        update = OxmlElement("w:updateFields")
        update.set(qn("w:val"), "true")
        doc.settings.element.append(update)
    for section in sections:
        doc.add_heading(section["heading"], 1)
        doc.add_paragraph(section["body"])
    if image:
        doc.add_picture(image, width=Inches(5))
    doc.save(output)
    return docx_read(output)


def docx_review(input, output, target, comment, author, replacement=None):
    doc = Document(input)
    hits = [(p, i) for p in doc.paragraphs for i in range(len(p.text)) if p.text.startswith(target, i)]
    if len(hits) != 1:
        raise ValueError("Expected one unambiguous body text match")
    p, start = hits[0]
    end = start + len(target)
    if any(e.tag not in (qn("w:r"), qn("w:pPr")) for e in p._p):
        raise ValueError("Complex paragraph: edit refused")
    selected, offset = [], 0
    for run in p.runs:
        text = run.text
        lo, hi = max(0, start-offset), min(len(text), end-offset)
        offset += len(text)
        if lo >= hi:
            continue
        if any(e.tag not in (qn("w:rPr"), qn("w:t")) for e in run._r):
            raise ValueError("Non-text run: edit refused")
        for part, include in [(text[:lo], False), (text[lo:hi], True), (text[hi:], False)]:
            if part:
                clone = Run(deepcopy(run._r), p)
                clone.text = part
                run._r.addprevious(clone._r)
                if include:
                    selected.append(clone)
        p._p.remove(run._r)
    doc.add_comment(selected, text=comment, author=author)
    if replacement is not None:
        seq = max([int(v) for v in doc.element.xpath(".//@w:id")] + [0])
        for n, tag in enumerate(["del", "ins"], 1):
            change = OxmlElement("w:" + tag)
            for k, v in dict(author=author, id=str(seq+n), date=datetime.now(timezone.utc).isoformat(timespec="seconds")).items():
                change.set(qn("w:"+k), v)
            if tag == "del":
                selected[0]._r.addprevious(change)
                for r in selected:
                    for t in r._r.xpath("./w:t"):
                        t.tag = qn("w:delText")
                    change.append(r._r)
                deleted = change
            else:
                new = Run(deepcopy(selected[0]._r), p)
                new.text = replacement
                change.append(new._r)
                deleted.addnext(change)
    doc.save(output)
    return docx_read(output)
