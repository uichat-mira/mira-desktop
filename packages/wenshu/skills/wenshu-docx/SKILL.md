---
name: wenshu-docx
description: Create or revise Word reports, preserve styles and review tracked changes.
license: Apache-2.0
---

<!-- Adapted by Mira from Anthropic and OpenAI. See UPSTREAM.md for sources and engine changes. -->

Use docx_read for paragraphs and revision counts, docx_create for ordinary reports, docx_review on a unique phrase for comments and tracked replacements. Use python-docx for custom Word layouts, and office_export for PDF.

Use tool_search for WenShu tools. Preserve inputs and use new workspace-relative output names. For custom work use wenshu_runtime and wenshu_examples, then run scripts only through authorized host tools with the returned executable. Do not install additional dependencies.
Check generated files with wenshu_validate. If the model supports images, use page_preview with new PNG paths for the visual checks below. Otherwise state that visual review is pending. Do not retry unsupported image calls or infer appearance from structural checks.

## Creating with python-docx
- Set page dimensions explicitly in each section. US Letter is 12240 × 15840 twips (1440 per inch). For landscape set WD_ORIENT.LANDSCAPE and swap page width and height.
- Use fixed table layout, set both column and cell widths, and fit their sum inside the margins. Shade with w:shd val="clear" and fill, never solid shading.
- Use native List Bullet or configured numbering, not typed bullets. Use add_picture with one dimension to retain aspect ratio.
- Use separate paragraphs for distinct blocks. Add a page break in a run or set page_break_before.
- Define font family, size, spacing before and after, and keep_with_next for each heading style. Use built-in Heading 1…9 or set outline levels explicitly for TOC inclusion.
- Use a bottom paragraph border for horizontal rules. Use a RIGHT tab stop with WD_TAB_LEADER.DOTS for dot leaders.

For new python-docx documents set `doc.settings.element.find(qn("w:zoom")).set(qn("w:percent"), "100")` with `qn` from `docx.oxml.ns` when the default zoom element lacks a percentage.
Use add_picture with one size constraint, set repeat table headers and inspect rows across page breaks. Keep editable sources when exporting with office_export.

## Editing existing documents

Read the original first. Preserve section breaks, paragraph styles, fields, drawings and relationships. Edit individual runs, since setting paragraph.text discards formatting. For a phrase fragmented across runs, use docx_review with a unique target. Never merge runs across bookmarks, field boundaries or tracked changes.

**Tracked changes:** use docx_review for a comment with an optional tracked replacement. Read back the result and check inserted and deleted text, author and revision counts against the original. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

A deleted paragraph mark joins the current paragraph to the next when accepted. Check for an empty numbered paragraph in the accepted view. Preserve tracked edits unless acceptance was requested. WenShu does not bulk-accept arbitrary revisions.

## Comments

Use docx_review with the exact target, author and comment. Omit replacement when the text must stay unchanged. If the target repeats, disambiguate it first. Verify that the comment range and reference anchor the intended runs. A comments part by itself does not make a visible annotation.
For legacy binary documents request an OOXML copy.

# OpenAI Codex workflow and acceptance checks

## When to use
- Read or review DOCX content where layout matters (tables, diagrams, pagination).
- Create or edit DOCX files with professional formatting.
- Validate visual layout before delivery.

## Workflow
1. Prefer visual review (layout, tables, diagrams).
2. Use `python-docx` for edits and structured creation (headings, styles, tables, lists).
3. After each meaningful change, re-render and inspect the pages.
4. If visual review is not possible, extract text with `python-docx` as a fallback and call out layout risk.
5. Keep intermediate outputs organized and clean up after final approval.

Use page_preview for visual QA. Keep temporary renders separate from deliverables.

## Quality expectations
- Deliver a client-ready document: consistent typography, spacing, margins, and clear hierarchy.
- Avoid formatting defects: clipped/overlapping text, broken tables, unreadable characters, or default-template styling.
- Charts, tables, and visuals must be legible in rendered pages with correct alignment.
- Use ASCII hyphens only. Avoid U+2011 (non-breaking hyphen) and other Unicode dashes.
- Citations and references must be human-readable; never leave tool tokens or placeholder strings.

## Final checks
- Re-render and inspect every page at 100% zoom before final delivery.
- Fix any spacing, alignment, or pagination issues and repeat the render loop.
- Confirm there are no leftovers (temp files, duplicate renders) unless the user asks to keep them.
