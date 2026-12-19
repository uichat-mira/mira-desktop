---
name: docx
description: "Create and review Word documents (.docx) through Mira WenShu. Covers structured DOCX creation, native comments, tracked changes, non-destructive review copies, and safe format-preserving routing boundaries."
---

# DOCX workflow

Use the deterministic Node/OOXML domain engine via `office_document` only if
that tool is already available in the current governed tool scope. Read its
schema before execution. No Skill grants authority or requires a Child, private
runtime lifecycle, package installation, Python or terminal workaround. If the
tool is unavailable, report the missing capability instead of claiming success.

Read `skill://docx/references/office-runtime-reference.md` for domain details.

## Route A — Existing DOCX whose formatting matters

Use the existing `.docx` as the document foundation and preserve it by default.

Supported deterministic review semantics:

- native Word comments anchored to exact visible text;
- suggested replacements represented as Track Changes deletion + insertion;
- non-destructive output to a new `.docx` copy.

Do not use plain-text editing, arbitrary ZIP surgery, or blind XML replacement on DOCX binaries.

Current safe editing boundary: review anchors must resolve to exact visible text in a simple Word text run. If the runtime refuses a complex run, do not force a lossy rewrite.

## Route B — DOCX used only as a content source

If the `.docx` is only reference material and formatting does not matter, use `office_document` with `operation=inspect` for a bounded text preview. Do not create a modified DOCX artifact unless the task actually requests one.

## Route C — Create a new DOCX

The deterministic WenShu runtime supports structured creation with:

- title;
- paragraphs using semantic styles (`title`, `heading1`, `heading2`, `heading3`, `body`);
- bold text at the current paragraph-run level;
- simple tables expressed as rows and cells;
- native `.docx` output.

# Part 2: Current deterministic runtime

The current implementation is anchored in:

```text
server/src/microapps/office-suite/
  create.ts
  document-review.ts
  document.ts
  runtime.ts
  contract.ts
```

Capabilities include:

- `docx@9` structured DOCX creation;
- Office package inspection and artifact handling;
- native `comments.xml` creation and relationship/content-type wiring;
- comment range/reference anchors;
- `w:trackRevisions` enablement;
- tracked insertion/deletion through `w:ins`, `w:del`, and `w:delText`;
- non-destructive output copies;
- refusal of unsafe complex-run rewrites.

Use `office_document` with `operation=create`, `operation=review`, or `operation=inspect`, according to its disclosed schema. The existing approval and workspace boundary applies to every write.

# Hard Rules

1. Never overwrite the source DOCX during review unless a future explicit contract says otherwise.
2. Never use text-file editing tools on a DOCX binary.
3. Do not force lossy rewrites when the exact edit target cannot be localized safely.
4. Keep large document bytes out of semantic Skill state; use file/artifact references at the runtime boundary.
5. Do not claim arbitrary lossless Word editing beyond the current deterministic contract.
6. Package presence never grants a tool. Do not bypass an unavailable tool or approval.

# Quality Standard

A completed deterministic DOCX operation should satisfy all applicable checks:

- the requested output file exists;
- the document is readable by a normal DOCX consumer / available verification path;
- requested content is present;
- review tasks preserve the source file and create a distinct output;
- comments/revisions use native Word structures when those semantics are requested;
- unsupported complex edits fail explicitly instead of silently degrading the document.

For the exact runtime surface and current boundaries, read `references/office-runtime-reference.md`.
