---
name: xlsx
description: "Open, create, read, analyze, edit, fix, and validate Excel/spreadsheet files through an XML-first workflow derived from MiniMax's MIT-licensed minimax-xlsx skill. Preserve existing workbook structure, keep formulas live, and use deterministic scripts for packing and validation."
license: MIT
metadata:
  upstream: "MiniMax-AI/skills/skills/minimax-xlsx"
  upstreamCommit: "60aaae52bb2af8162732751a4332f62a5fef518b"
---

# Mira WenShu XLSX

This Skill uses the MiniMax XLSX workflow as its implementation baseline.

Use the governed `office_spreadsheet` domain tool directly. Reading this Skill grants no tool authority. Main and Child use the same native Agent loop and existing approval boundary.

## Task routing

- CREATE: `operation=create`, `outputPath` and `parts` (map of OOXML part paths to complete replacement XML strings). The runtime copies the bundled MiniMax template, applies only these replacements, packs and statically validates the result.
- EDIT/FIX: `operation=inspect` lists actual package parts and workbook XML; `operation=read_part` retrieves the exact XML for a selected part. Submit `operation=modify`, `inputPath`, a different `outputPath` with the same extension, and only the changed XML parts. Unlisted parts remain byte-identical, including binary VBA parts. Do not reconstruct a complex workbook.
- VERIFY: `operation=verify` performs deterministic static package/formula checks. `operation=recalc` explicitly creates a separate simple XLSX verification copy only if LibreOffice is available; not a lossless editing path.
- READ: inspect and read selected parts without modifying the source. `operation=template` lists template parts; `read_part` without inputPath reads a selected template XML part.

Read only the needed references:
- `skill://xlsx/references/create.md` and `skill://xlsx/references/format.md` for creation.
- `skill://xlsx/references/edit.md` and `skill://xlsx/references/fix.md` for edits.
- `skill://xlsx/references/validate.md` for validation.

For a simple sheet, replace only `xl/worksheets/sheet1.xml`. Use inline strings or correctly indexed shared strings. Every derived value remains a live formula in a `<f>` node, without leading equals; clear stale formula cache in changed cells. If adding sheets, update workbook XML, relationships and content types together. Never send a shell command, Python executable or arbitrary script path. Preserve the original workbook and unknown parts; unsupported structural changes must fail explicitly.

## Formula rules

1. Derived/projected/linked values stay as formulas, never Python-computed pasted values.
2. Cross-sheet references must target real sheet names.
3. Do not silently replace unsupported formulas, chart types, styles, or workbook structures with guessed alternatives.
4. A protocol or package construct that cannot be preserved or executed faithfully must fail explicitly.

## Deterministic validation

Validation is code, not model judgment.

- `scripts/xlsx_pack.py` rejects malformed XML before packing.
- `scripts/formula_check.py` performs static formula/package checks.
- `scripts/libreoffice_recalc.py` is an optional Tier-2 recalculation path when LibreOffice is actually available.

Do not use an LLM to inspect generated values and decide whether deterministic code "probably worked". If a deterministic operation fails, repair the protocol/input or implementation.

Dynamic recalculation is not silently downgraded to success. If LibreOffice is unavailable, report that Tier-2 recalculation was unavailable; do not claim that formulas were recalculated.

## Financial formatting baseline

- hard-coded input / assumption font: blue `0000FF`
- formula / computed result font: black `000000`
- cross-sheet reference formula font: green `00B050`

Read `skill://xlsx/references/format.md` before building a styled financial workbook.

## Hard rules

1. CREATE uses the OOXML template path.
2. EDIT/FIX preserve the original package and edit OOXML surgically.
3. Never flatten live formulas into hardcoded calculated outputs.
4. Never silently drop workbook structures to make an operation easier.
5. Never fabricate source citations or business data.
6. Never treat model visual/readback judgment as an execution-success gate.
7. Always write the requested final workbook artifact, not only intermediate XML/spec files.
8. Never invoke `server/src/skills/xlsx/scripts/*.py` or any WenShu Python script through `terminal`.

## Completion

A task is complete when the requested deterministic operation succeeded, the final workbook artifact was written, and the required deterministic validation for that route passed. Optional Tier-2 recalculation is only claimed when it actually ran successfully.

## Upstream

Implementation baseline: MiniMax `minimax-xlsx`, MIT licensed, pinned to upstream commit `60aaae52bb2af8162732751a4332f62a5fef518b`. Mira-specific changes are limited to Skill routing, capability boundaries, and package paths.
