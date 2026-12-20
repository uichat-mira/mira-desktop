from datetime import date, time
from math import isfinite
from zipfile import ZipFile

from convert import parse, validate_package
from lxml import etree as ET
from openpyxl import Workbook, load_workbook
from openpyxl.formula.translate import Translator
from openpyxl.utils.cell import coordinate_to_tuple
from openpyxl.utils import column_index_from_string, get_column_letter, range_boundaries

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def bounds(area, limit):
    a, b, c, d = range_boundaries(area)
    if not all((a, b, c, d)) or not (1 <= a <= c <= 16384 and 1 <= b <= d <= 1048576):
        raise ValueError("Use a finite A1 range")
    if (c - a + 1) * (d - b + 1) > limit:
        raise ValueError(f"Range exceeds {limit} cells")
    return a, b, c, d


def xlsx_create(output, sheets, draft=False):
    formulas = 0
    w = Workbook()
    w.remove(w.active)
    for name, rows in sheets.items():
        if len(name) > 31 or name.lower() in [n.lower() for n in w.sheetnames]:
            raise ValueError("Invalid or duplicate sheet name")
        s = w.create_sheet(name)
        for row in rows:
            s.append(row)
            formulas += sum(
                isinstance(v, str) and len(v) > 1 and v.startswith("=") for v in row
            )
    if formulas and not draft:
        # Keep drafts private until the calculation engine validates every cell.
        w.save("draft.xlsx")
        result = xlsx_recalculate("draft.xlsx", output)
        if result["verified"] != formulas:
            raise ValueError("Not all formulas were verified")
        return {"sheets": w.sheetnames, "recalculated": True, **result}
    w.save(output)
    return {
        "sheets": load_workbook(output, read_only=True).sheetnames,
        "recalculated": False,
    }


def value(c):
    if isinstance(c.value, (date, time)):
        return c.value.isoformat()
    return c.value


def xlsx_read(input, sheet, range):
    a, b, c, d = bounds(range, 2000)
    w = load_workbook(input, read_only=True)
    cache = load_workbook(input, read_only=True, data_only=True)

    def read(ws):
        return [
            [value(x) for x in row]
            for row in ws.iter_rows(min_col=a, min_row=b, max_col=c, max_row=d)
        ]

    rows, results = read(w[sheet]), read(cache[sheet])
    nums = [v for row in results for v in row if type(v) in (int, float)]
    return {
        "sheets": w.sheetnames,
        "rows": rows,
        "cached": results,
        "numericCount": len(nums),
        "numericSum": sum(nums),
    }


def xlsx_fill(input, output, sheet, range, formula):
    from builtins import range as span

    a, b, c, d = bounds(range, 100000)
    w = load_workbook(input, read_only=True)
    part = w[sheet]._worksheet_path
    transform = Translator(formula, origin=f"{get_column_letter(a)}{b}")
    with ZipFile(input) as src, ZipFile(output, "w") as dst:
        root = parse(src.read(part))
        block = root.find(NS + "sheetData")
        if root.find(NS + "mergeCells") is not None:
            raise ValueError("Fill requires an unmerged sheet")
        existing = {int(r.get("r")): r for r in block}
        for i in span(b, d + 1):
            row = existing.get(i)
            if row is None:
                row = ET.SubElement(block, NS + "row", r=str(i))
            cells = {x.get("r"): x for x in row.findall(NS + "c")}
            for j in span(a, c + 1):
                ref = f"{get_column_letter(j)}{i}"
                cell = cells.get(ref)
                if cell is None:
                    cell = ET.SubElement(row, NS + "c", r=ref)
                if cell.xpath('./*[local-name()="f" and @t]'):
                    raise ValueError("Shared or array formula refused")
                cell[:] = []
                cell.attrib.pop("t", None)
                ET.SubElement(cell, NS + "f").text = transform.translate_formula(ref)[
                    1:
                ]
            row[:] = sorted(
                row,
                key=lambda x: (
                    column_index_from_string(x.get("r").rstrip("0123456789"))
                    if x.tag == NS + "c"
                    else 20000
                ),
            )
        block[:] = sorted(block, key=lambda x: int(x.get("r")))
        dimension = root.find(NS + "dimension")
        if dimension is not None:
            root.remove(dimension)
        for item in src.infolist():
            dst.writestr(
                item, ET.tostring(root) if item.filename == part else src.read(item)
            )
    check = load_workbook(output, read_only=True)[sheet]
    if check.cell(b, a).value != formula:
        raise ValueError("Formula roundtrip failed")
    return {
        "cells": (c - a + 1) * (d - b + 1),
        "recalculated": False,
        "warning": "Recalculate before using cached values",
    }


def xlsx_recalculate(input, output):
    # Only transplant computed values. Keep charts, styles and original formula text.
    import ironcalc

    validate_package(input)
    calc = ironcalc.load_from_xlsx(str(input))
    calc.evaluate()
    sheets = {s["name"]: i for i, s in enumerate(calc.get_worksheets_properties())}
    original = load_workbook(input, read_only=True)
    total = 0
    with ZipFile(input) as src, ZipFile(output, "w") as dst:
        parts = {s._worksheet_path: s.title for s in original.worksheets}
        for item in src.infolist():
            buf = src.read(item)
            if item.filename in parts:
                name = parts[item.filename]
                root = parse(buf)
                for f in root.iter(NS + "f"):
                    cell = f.getparent()
                    ref = cell.get("r")
                    if f.get("t", "normal") not in ("normal", "shared"):
                        raise ValueError(f"Unsupported formula type at {name}!{ref}")
                    pos = (sheets[name], *coordinate_to_tuple(ref))
                    kind = calc.get_cell_type(*pos)
                    val = calc.get_cell_value(*pos)
                    if (
                        kind == ironcalc.CellType.ErrorValue
                        or type(val) not in (int, float, bool, str)
                        or (isinstance(val, float) and not isfinite(val))
                    ):
                        raise ValueError(
                            f"Unverified result {name}!{ref}: {val}. Use cell references, not labels after =."
                        )
                    v = cell.find(NS + "v")
                    if v is None:
                        v = ET.SubElement(cell, NS + "v")
                    cell.set(
                        "t",
                        "b"
                        if isinstance(val, bool)
                        else "str"
                        if isinstance(val, str)
                        else "n",
                    )
                    v.text = str(int(val) if isinstance(val, bool) else val)
                    total += 1
                buf = ET.tostring(root)
            dst.writestr(item, buf)
    load_workbook(output, read_only=True, data_only=True)
    return {"engine": "IronCalc", "verified": total}
