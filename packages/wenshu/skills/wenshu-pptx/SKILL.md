---
name: wenshu-pptx
description: Design editable PowerPoint decks and check charts, slide bounds and layout.
---
# Editable slides
- Inspect existing slides with pptx_read. Preserve masters and layouts. For a unique text fragment use pptx_replace. For complex edits use python-pptx and change individual runs.
- Set the audience, decision and one takeaway per slide. Use a consistent grid, restrained palette and high contrast. Vary layouts with the evidence: a comparison, trend chart or process diagram. Keep titles clear of chart labels and sources.
- Use pptx_create for a simple deck. For custom work use the absolute PptxGenJS SDK returned by wenshu_runtime from a CommonJS .cjs script, LAYOUT_WIDE (13.333 × 7.5 inches). Use fresh options per object. Keep text, tables, shapes and charts native and editable. Preserve image aspect ratios.
- Run pptx_read for text, objects and off-slide bounds. Check rendered slides for overlap, overflow, margins, glyphs and legibility. Repair the source and review changed slides again.

Use WenShu tools via tool_search. Work with workspace-relative paths and new output names. For custom scripts discover the installed SDK with wenshu_runtime and request wenshu_examples with format pptx as needed. Execute only through authorized host tools. If unavailable, explain the limitation.
For generated files run wenshu_validate, resolve issues and recheck before delivery. Use page_preview with a new PNG per page for visual checks when vision is available. Otherwise explicitly distinguish structural checks from pending visual review.
