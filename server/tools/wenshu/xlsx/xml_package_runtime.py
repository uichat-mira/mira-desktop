#!/usr/bin/env python3
"""Managed adapter for the bundled MiniMax OOXML template, packer and checker.

All paths are resolved by the owning Harness tool; no model-supplied script,
executable, or extracted workspace path is accepted.
"""
from __future__ import annotations
import argparse
import json
import posixpath
import re
import stat
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

MAX_BYTES = 128 * 1024 * 1024
MAX_PART = 16 * 1024 * 1024
MAX_FILES = 12000

def safe_name(name: str) -> str:
    if (not isinstance(name, str) or not name or "\\" in name or ":" in name or
        any(part in ("", ".", "..") for part in name.split("/")) or
        any(ord(c) < 32 or c in '<>"|?*' for c in name) or
        any(part.endswith((".", " ")) or
            re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?",part,re.I)
            for part in name.split("/"))):
        raise ValueError(f"Invalid OOXML part path: {name!r}")
    return name

def xml_bytes(raw: bytes):
    if re.search(br"<!\s*(?:DOCTYPE|ENTITY)", raw, re.I) or b"\x00" in raw:
        raise ValueError("DTD, entity declarations and non-UTF8 XML are unsupported for modified parts")
    return ET.fromstring(raw)

def read_archive(source: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(source) as z:
        items = z.infolist()
        if len(items) > MAX_FILES or sum(i.file_size for i in items) > MAX_BYTES:
            raise ValueError("Workbook exceeds managed package limits")
        parts = {}
        seen = set()
        for i in items:
            name = safe_name(i.filename.rstrip("/"))
            mode = i.external_attr >> 16
            if stat.S_ISLNK(mode) or name.casefold() in seen:
                raise ValueError("Linked or duplicate workbook part")
            seen.add(name.casefold())
            if i.is_dir():
                continue
            if i.file_size > MAX_PART:
                raise ValueError("Workbook part exceeds managed package limit")
            parts[name] = z.read(i)
        return parts

def template_parts(root: Path) -> dict[str, bytes]:
    template = root / "templates" / "minimal_xlsx"
    parts = {}
    for p in template.rglob("*"):
        if p.is_symlink():
            raise ValueError("Linked template resource")
        if p.is_file():
            parts[safe_name(p.relative_to(template).as_posix())] = p.read_bytes()
    if "[Content_Types].xml" not in parts:
        raise ValueError("Bundled XLSX template missing")
    return parts

def check_relationships(parts):
    for name, raw in parts.items():
        if not name.endswith(".rels"):
            continue
        root = ET.fromstring(raw)
        base = "" if name == "_rels/.rels" else posixpath.dirname(posixpath.dirname(name))
        for rel in root:
            if rel.get("TargetMode") == "External":
                continue
            target = rel.get("Target", "")
            if not target or "\\" in target or ":" in target:
                raise ValueError(f"Invalid internal relationship in {name}")
            normalized = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(base,target))
            if normalized.startswith("../") or normalized not in parts:
                raise ValueError(f"Missing relationship target in {name}: {target}")

def update_parts(parts, edits):
    if not isinstance(edits, dict) or not edits:
        raise ValueError("parts must be a non-empty map of OOXML part paths to XML text")
    for name, content in edits.items():
        safe_name(name)
        if not name.endswith((".xml", ".rels")) or not isinstance(content, str):
            raise ValueError("Only explicit XML part replacements are supported")
        if any(n.casefold() == name.casefold() and n != name for n in parts):
            raise ValueError("Case-colliding OOXML part")
        raw = content.encode("utf-8")
        if len(raw) > MAX_PART:
            raise ValueError("XML part exceeds managed limit")
        root = xml_bytes(raw)
        if name.endswith(".rels") and any(r.get("TargetMode") == "External" for r in root):
            # Existing external links remain byte-for-byte in unmodified parts.
            # Never introduce or alter external relationship targets here.
            old = ET.fromstring(parts[name]) if name in parts else []
            before = [ET.tostring(r) for r in old if r.get("TargetMode") == "External"]
            after = [ET.tostring(r) for r in root if r.get("TargetMode") == "External"]
            if before != after:
                raise ValueError("New or changed external relationships are unsupported")
        parts[name] = raw
    if len(parts) > MAX_FILES or sum(map(len,parts.values())) > MAX_BYTES:
        raise ValueError("Workbook exceeds managed package limits")
    check_relationships(parts)

def check_package(parts, expected_extension):
    # Check XML without executing any document content. Refuse DTDs and
    # malformed content even in untouched parts; preserve original bytes.
    for name,raw in parts.items():
        if name.endswith((".xml",".rels")): xml_bytes(raw)
    check_relationships(parts)
    root=ET.fromstring(parts["[Content_Types].xml"])
    if root.tag!="{http://schemas.openxmlformats.org/package/2006/content-types}Types":
        raise ValueError("Invalid content-types root")
    ns="{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    book=ET.fromstring(parts["xl/workbook.xml"])
    if book.tag!=ns+"workbook" or not book.findall(ns+"sheets/"+ns+"sheet"):
        raise ValueError("Workbook must contain a worksheet")
    for name,raw in parts.items():
        if re.fullmatch(r"xl/worksheets/[^/]+\.xml",name):
            sheet=ET.fromstring(raw)
            if sheet.tag!=ns+"worksheet" or sheet.find(ns+"sheetData") is None:
                raise ValueError(f"Invalid worksheet root or missing sheetData: {name}")
    types={item.get("PartName"):item.get("ContentType") for item in root if item.get("PartName")}
    required="application/vnd.ms-excel.sheet.macroEnabled.main+xml" if expected_extension==".xlsm" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
    if types.get("/xl/workbook.xml")!=required:
        raise ValueError("Workbook extension and content type do not match")
    if expected_extension==".xlsx" and any(n.lower().endswith("vbaproject.bin") for n in parts):
        raise ValueError("XLSX must not contain VBA")
    for name in types:
        if name.lstrip("/") not in parts:
            raise ValueError(f"Missing content-type part: {name}")

def verify(path, check):
    result = check(str(path))
    if result["error_count"]:
        raise ValueError("Static formula validation failed: " + json.dumps(result["errors"][:12],ensure_ascii=False))
    return result

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("operation",choices=["template","inspect","read_part","create","modify","verify","recalc"])
    parser.add_argument("--package-root",required=True)
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--spec")
    parser.add_argument("--part")
    args=parser.parse_args()
    root=Path(args.package_root)
    sys.path.insert(0,str(root/"scripts"))
    from xlsx_pack import pack
    from formula_check import check
    if args.operation == "template" or (args.operation=="read_part" and not args.input):
        parts=template_parts(root)
    else:
        parts=template_parts(root) if args.operation=="create" else read_archive(Path(args.input))
    if args.operation in ("template","inspect"):
        data={"parts":[{"path":n,"bytes":len(raw)} for n,raw in sorted(parts.items())],"workbook":parts["xl/workbook.xml"].decode("utf-8")[:16000]}
    elif args.operation == "read_part":
        name=safe_name(args.part)
        if not name.endswith((".xml",".rels")) or name not in parts:
            raise ValueError("Requested XML part is unavailable")
        if len(parts[name]) > 256*1024:
            raise ValueError("XML part exceeds read limit; use a smaller workbook")
        data={"part":name,"xml":parts[name].decode("utf-8")}
    elif args.operation == "verify":
        check_package(parts,Path(args.input).suffix.lower())
        data=verify(args.input,check)
    elif args.operation == "recalc":
        # Recalculation is an explicit separate verification copy, not an
        # editing engine. Only basic formula worksheets without other active
        # package structures may reach the host LibreOffice process.
        check_package(parts,".xlsx")
        allowed_fixed={"[Content_Types].xml","_rels/.rels","xl/workbook.xml",
            "xl/_rels/workbook.xml.rels","xl/styles.xml","xl/sharedStrings.xml",
            "docProps/core.xml","docProps/app.xml","xl/theme/theme1.xml"}
        if any(n not in allowed_fixed and not re.fullmatch(r"xl/worksheets/sheet[0-9]+\.xml",n) for n in parts):
            raise ValueError("Tier-2 recalculation unavailable for complex workbooks")
        for n, raw in parts.items():
            if n.endswith(".rels") and any(r.get("TargetMode")=="External" for r in ET.fromstring(raw)):
                raise ValueError("Tier-2 recalculation unavailable for external relationships")
            if n=="xl/workbook.xml" or n.startswith("xl/worksheets/"):
                for el in ET.fromstring(raw).iter():
                    tag=el.tag.rsplit("}",1)[-1]
                    if tag in ("definedName","externalReference","hyperlink","oleObject","control"):
                        raise ValueError("Tier-2 recalculation unavailable for active or named constructs")
                    if tag=="f":
                        formula=el.text or ""
                        funcs=re.findall(r"([A-Za-z_][A-Za-z0-9_.]*)\s*\(",formula)
                        if not re.fullmatch(r"[A-Za-z0-9$.,:!+'()*/^% _-]+",formula) or any(f.upper() not in {"SUM","AVERAGE","MIN","MAX","COUNT","ROUND","ABS","IF","AND","OR","SUMIF","COUNTIF"} for f in funcs):
                            raise ValueError("Tier-2 recalculation unavailable for this formula")
        from libreoffice_recalc import recalculate
        ok,message,_=recalculate(args.input,args.output)
        if not ok: raise ValueError(message)
        data={"method":"libreoffice","verification":verify(args.output,check),"verificationCopy":True}
    else:
        edits=json.loads(Path(args.spec).read_text(encoding="utf-8"))
        before_macro={n:b for n,b in parts.items() if n.lower().endswith("vbaproject.bin")}
        before_macro_rels = {}
        if before_macro:
            for name,raw in parts.items():
                if name.endswith(".rels"):
                    values=[ET.tostring(r) for r in ET.fromstring(raw) if "vbaProject" in r.get("Type","")]
                    if values: before_macro_rels[name]=values
        update_parts(parts,edits)
        if before_macro:
            if any(parts.get(n)!=raw for n,raw in before_macro.items()):
                raise ValueError("VBA bytes must be preserved")
            for name,values in before_macro_rels.items():
                if [ET.tostring(r) for r in ET.fromstring(parts[name]) if "vbaProject" in r.get("Type","")]!=values:
                    raise ValueError("VBA relationships must be preserved")
        check_package(parts,Path(args.output).suffix.lower())
        with tempfile.TemporaryDirectory(prefix="mira-xlsx-xml-") as tmp:
            folder=Path(tmp)/"parts";folder.mkdir()
            for name,raw in parts.items():
                dest=folder/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(raw)
            pack(str(folder),args.output)
        data={"verification":verify(args.output,check),"partCount":len(parts),"modifiedParts":list(edits)}
    print(json.dumps({"status":"success","data":data},ensure_ascii=False))

if __name__=="__main__":
    try: main()
    except Exception as e:
        print(json.dumps({"status":"error","message":str(e)},ensure_ascii=False),file=sys.stderr)
        sys.exit(1)
