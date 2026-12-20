import sys
from pathlib import Path
from zipfile import ZipFile

from lxml import etree as ET


def parse(blob):
    tree = ET.fromstring(blob, ET.XMLParser(resolve_entities=False, no_network=True))
    if tree.getroottree().docinfo.doctype:
        raise ValueError("No DTDs in office documents")
    return tree


def validate_package(source):
    with ZipFile(source) as package:
        for key in package.namelist():
            if key.endswith(".rels") and parse(package.read(key)).xpath(
                '//*[@TargetMode="External"]'
            ):
                raise ValueError("Conversion refuses external links")
            if key.endswith("vbaProject.bin") or "/externalLinks/" in key:
                raise ValueError("Linked or macro-enabled package refused")
            if key.startswith("xl/worksheets/") and key.endswith(".xml"):
                for formula in parse(package.read(key)).xpath(
                    '//*[local-name()="f"]/text()'
                ):
                    if any(
                        s in formula.upper()
                        for s in ("WEBSERVICE", "DDE(", "RTD(", "://", "FILE:", "|")
                    ):
                        raise ValueError("External formula refused")


def workbook_for_export(source, cache_issues):
    # office2pdf renders chart caches. Refresh them only in the private print copy.
    from openpyxl import load_workbook
    from sheets import xlsx_recalculate

    calculated = Path("calculated.xlsx")
    xlsx_recalculate(source, calculated, cache_issues=cache_issues)
    with ZipFile(calculated) as src:
        charts = {k for k in src.namelist() if k.startswith("xl/charts/chart") and k.endswith(".xml")}
        if not charts:
            return calculated
        book = load_workbook(calculated, read_only=True, data_only=True)
        target = Path("print.xlsx")
        try:
            with ZipFile(target, "w") as dst:
                for item in src.infolist():
                    data = src.read(item)
                    if item.filename in charts:
                        data = refresh_chart(data, book)
                    dst.writestr(item, data)
        finally:
            book.close()
        return target


def refresh_chart(data, book):
    from openpyxl.utils.cell import range_to_tuple
    from openpyxl.chart.data_source import NumData, NumVal, StrData, StrVal

    ns = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
    root = parse(data)
    if root.find(".//" + ns + "multiLvlStrRef") is not None:
        raise ValueError("Multilevel chart references are unsupported")
    for ref in root.iter(ns + "numRef", ns + "strRef"):
        formula = ref.findtext(ns + "f")
        name, (left, top, right, bottom) = range_to_tuple(formula)
        if not all((left, top, right, bottom)) or (left != right and top != bottom):
            raise ValueError("A chart series requires a finite row or column")
        if not 1 <= (right - left + 1) * (bottom - top + 1) <= 100000:
            raise ValueError("Invalid chart series size")
        sheet = book[name.replace("''", "'")]
        rows = sheet.iter_rows(min_row=top, max_row=bottom, min_col=left, max_col=right)
        values = {}
        for i, cell in enumerate(c for row in rows for c in row):
            if cell.data_type == "e":
                raise ValueError("Chart references an error cell")
            if cell.value is not None:
                values[i] = cell.value
        if not values:
            raise ValueError("Empty chart reference")
        numeric = ref.tag == ns + "numRef"
        # openpyxl set_categories writes numRef even for text labels. Only
        # retype the category axis of the print copy, never the data series.
        if numeric and any(isinstance(v, str) for v in values.values()):
            if ref.getparent().tag != ns + "cat":
                raise ValueError(f"Chart series {formula} contains text. Exclude labels from numeric data.")
            ref.tag = ns + "strRef"
            for old in ref.findall(ns + "numCache"):
                ref.remove(old)
            numeric = False
        tag = "numCache" if numeric else "strCache"
        points = [NumVal(idx=i, v=v) if numeric else StrVal(idx=i, v=str(v))
                  for i, v in values.items()]
        count = max(right - left, bottom - top) + 1
        cache = (NumData if numeric else StrData)(ptCount=count, pt=points)
        old = ref.find(ns + tag)
        if old is not None:
            ref.remove(old)
        ref.insert(1, cache.to_tree(tagname=tag, namespace=ns[1:-1]))
    return ET.tostring(root)


def convert(source, *, cache_issues=None):
    from office2pdf import ConvertOptions, convert_path

    if Path(source).suffix == ".xlsx":
        source = workbook_for_export(source, cache_issues)
    else:
        validate_package(source)
    face = {"darwin": "Heiti SC", "win32": "Microsoft YaHei"}.get(sys.platform)
    result = convert_path(source, ConvertOptions(last_resort_font_family=face))
    for warning in result.warnings:
        if warning.kind != "FallbackUsed" or warning.to == ".notdef":
            raise ValueError(warning.message)
    return result.pdf
