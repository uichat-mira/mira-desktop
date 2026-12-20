---
name: wenshu-xlsx
description: Build or audit Excel models with live cross-sheet formulas, charts and verified totals.
---
# Excel models
For a new workbook with ordinary formulas, start directly with xlsx_create. It supports multiple sheets and calculates cross-sheet references in one call. Skip environment probes and sample workbooks. Use a custom script only for requirements beyond this tool, such as chart design or styled templates.
- Inspect existing sheets with xlsx_read on bounded ranges. Identify input cells, units, dates and formula dependencies. Preserve original formulas with openpyxl load_workbook(data_only=False). Never save a values-only copy over formulas.
- Use xlsx_create for rectangular data with real leading = formulas. For formatting and native charts use openpyxl. Keep assumptions in labeled input cells and link derived amounts. For example, use ='收入'!B2-'支出'!B2 for January profit and =SUM(B2:M2) for annual totals. Anchor fixed rates with absolute references. Use xlsx_fill for translated relative references.
- For openpyxl charts use a fresh Reference for each series and call add_data once per range. Keep labels outside numeric data. Set categories separately and verify every series range after saving.
- Distinguish editable inputs, calculated cells and totals. For styled workbooks, set readable widths, currency and percentage formats, freeze headers and keep charts clear of data.
- xlsx_create normally calculates on save. After script edits or stale caches, run xlsx_recalculate on a new copy. Read both formulas and cached results with xlsx_read. Independently reconcile one period and any requested totals. For scenario models change one input in a disposable copy, recalculate and verify downstream deltas. Deliver the original assumptions. Treat missing caches, unsupported formulas and errors as unresolved, never replace formulas with constants.

Use WenShu tools via tool_search. Work with workspace-relative paths and new output names. For custom scripts discover the installed SDK with wenshu_runtime and request wenshu_examples with format xlsx as needed. Execute only through authorized host tools. If unavailable, explain the limitation.
For generated files run wenshu_validate, resolve issues and recheck before delivery. Use page_preview with a new PNG per page for visual checks when vision is available. Otherwise explicitly distinguish structural checks from pending visual review.
