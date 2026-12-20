---
name: wenshu-docx
description: Create or revise Word reports, preserve styles and review tracked changes.
---
# Word reports and review
- For an existing document inspect docx_read first. Confirm the target paragraph, heading hierarchy, revision count and any content outside the body. Use docx_review with one unique phrase, author and comment for review. Include replacement only for a requested tracked change. Read the copy back and check revisions.
- Use docx_create for simple sections. For styled tables, headers, page numbers or template work, use python-docx Document(path). Preserve section breaks and styles. Edit individual runs instead of flattening paragraphs. Apply heading styles in order, keep headings with the following paragraph, repeat table headers, fit columns within printable width and preserve image aspect ratios.
- Check long tables, page breaks, orphan headings and missing glyphs. Export with office_export only when a PDF is needed. Keep the editable original.

Use WenShu tools via tool_search. Work with workspace-relative paths and new output names. For custom scripts discover the installed SDK with wenshu_runtime and request wenshu_examples with format docx as needed. Execute only through authorized host tools. If unavailable, explain the limitation.
For generated files run wenshu_validate, resolve issues and recheck before delivery. Use page_preview with a new PNG per page for visual checks when vision is available. Otherwise explicitly distinguish structural checks from pending visual review.
