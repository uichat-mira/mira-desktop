import json
import os
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))


def main():
    job = json.load(sys.stdin)
    name, data = job["name"], job["data"]
    for file in [data.get("input"), *data.get("inputs", [])]:
        if file and zipfile.is_zipfile(file):
            with zipfile.ZipFile(file) as archive:
                if sum(e.file_size for e in archive.infolist()) > 256 * 1024**2:
                    raise ValueError("Expanded file exceeds 256 MiB")
    module = {
        "wenshu": "professional",
        "pdf": "documents",
        "pptx": "slides",
        "office": "slides",
        "page": "slides",
        "xlsx": "sheets",
        "docx": "word",
    }[name.split("_")[0]]
    # Native libraries (including IronCalc) can log directly to fd 1.
    # Reserve a private descriptor for the single JSON protocol response.
    with os.fdopen(os.dup(1), "w", encoding="utf-8") as response:
        os.dup2(2, 1)
        result = getattr(__import__(module), name)(**data)
        print(json.dumps(result, allow_nan=False), file=response)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001 - serialize worker failures on stderr
        sys.exit(f"{type(exc).__name__}: {exc}")
