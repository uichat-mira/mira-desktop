import os
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile

from lxml import etree as ET


def parse(blob):
    tree = ET.fromstring(blob, ET.XMLParser(resolve_entities=False, no_network=True))
    if tree.getroottree().docinfo.doctype:
        raise ValueError("No DTDs in office documents")
    return tree


def office_program():
    configured = os.environ.get("WENSHU_SOFFICE") or shutil.which("soffice")
    if configured:
        return configured
    paths = [
        Path("/Applications/LibreOffice.app/Contents/MacOS/soffice"),
        Path(os.environ.get("ProgramFiles", "C:/Program Files"))
        / "LibreOffice/program/soffice.com",
    ]
    return next((str(p) for p in paths if p.is_file() and p.is_absolute()), None)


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


def convert(source, fmt):
    exe = office_program()
    if not exe:
        raise RuntimeError("LibreOffice required: set WENSHU_SOFFICE")
    validate_package(source)
    dest = Path.cwd() / "converted"
    dest.mkdir()
    profile_path = Path.cwd() / "profile"
    # macOS headless LibreOffice can see only bundled faces. Register a local
    # CJK font in this invocation's private profile without copying it.
    face = Path("/System/Library/Fonts/STHeiti Light.ttc")
    if face.is_file():
        fonts = profile_path / "user" / "fonts"
        fonts.mkdir(parents=True)
        (fonts / "Heiti.ttc").symlink_to(face)
    profile = profile_path.as_uri()
    r = subprocess.run(
        [
            exe,
            "-env:UserInstallation=" + profile,
            "--headless",
            "--norestore",
            "--convert-to",
            fmt,
            "--outdir",
            str(dest),
            source,
        ],
        check=False,
        capture_output=True,
        timeout=80,
    )
    product = dest / (Path(source).stem + "." + fmt)
    if r.returncode or not product.is_file():
        raise RuntimeError(
            "LibreOffice conversion failed: " + r.stderr.decode(errors="replace")[-350:]
        )
    return product
