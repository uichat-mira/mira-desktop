---
name: wenshu-pdf
description: Extract PDF tables, fill editable forms, assemble pages or typeset a PDF report.
---
# PDF documents
- Inspect selected 1-based pages with pdf_read. Preserve page provenance when extracting tables and check headers, merged cells and totals against the page. Empty extracted text can indicate scans. Report extraction limits and never invent unreadable values.
- Match named text fields before pdf_fill. Keep fields editable, read them back and inspect long values visually. Use pdf_split for ordered pages or pdf_merge for multiple inputs. Verify order, count and form-field conflicts.
- Use pdf_create for a simple report, office_export for a source Office document. For custom layout use ReportLab Platypus with repeating table headers, or Canvas in points from the bottom left. Embed a font covering the actual characters. Use pypdf for page operations and pdfplumber for tables.
- Verify extracted text, margins, page breaks, table clipping and glyphs. Keep the editable source for corrections.

Use WenShu tools via tool_search. Work with workspace-relative paths and new output names. For custom scripts discover the installed SDK with wenshu_runtime and request wenshu_examples with format pdf as needed. Execute only through authorized host tools. If unavailable, explain the limitation.
For generated files run wenshu_validate, resolve issues and recheck before delivery. Use page_preview with a new PNG per page for visual checks when vision is available. Otherwise explicitly distinguish structural checks from pending visual review.
