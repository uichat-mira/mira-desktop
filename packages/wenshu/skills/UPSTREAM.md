# WenShu document skills

Mira adapted the following Apache-2.0 material for its built-in connector. See [LICENSE.txt](LICENSE.txt).
The Markdown retains selected English sections. Mira changed discovery, examples, dependencies,
rendering, recalculation and validation instructions to use WenShu and its installed libraries.
Each upstream revision is pinned for review.

## Anthropic

[anthropics/skills](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills)

- docx — page geometry, styling, tables, tracked changes and comments.
- xlsx — output requirements, formula verification, openpyxl pitfalls and financial models.
- pptx — PptxGenJS pitfalls, template editing, deck content and flow, design and QA.
- pdf — extraction, creation and manipulation. FORMS.md adapts the form inspection, coordinate and verification workflow.

## OpenAI

- [doc](https://github.com/openai/skills/tree/45d05d75363abf13f99d09e899d61e07b8010685/skills/.curated/doc) and [pdf](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/pdf) — workflow, quality expectations and final checks.
- [spreadsheet](https://github.com/openai/skills/tree/e6afb0d74cc75d220df2faf3dd6c635c2dc6a108/skills/.curated/spreadsheet) — formulas, citations, formatting, colors, financial and investment banking layouts.
- [slides](https://github.com/openai/skills/tree/e6afb0d74cc75d220df2faf3dd6c635c2dc6a108/skills/.curated/slides) — authoring and recreation rules. The two CommonJS modules under wenshu-pptx/assets are unchanged copies from slides/assets/pptxgenjs_helpers.
