import { describe, expect, it } from "vitest";
import { formatSkillCatalog, isStandardManifest, parseFrontmatter, projectSkillMetadata, validateSkillSummary } from "./standard-manifest";

describe("Agent Skills standard metadata", () => {
  it("parses BOM, CRLF, folded YAML and nested metadata without changing source bytes", () => {
    const raw = "\uFEFF---\r\nname: demo-skill\r\ndescription: >-\r\n  Read a note\r\n  and explain it.\r\nmetadata:\r\n  displayName: Example\r\ndisable-model-invocation: true\r\n---\r\n\r\n# Body\r\n";
    const {frontmatter, body} = parseFrontmatter(raw);
    expect(validateSkillSummary(frontmatter, "demo-skill")).toEqual({
      name: "demo-skill", description: "Read a note and explain it.", disableModelInvocation: true,
    });
    expect(projectSkillMetadata(frontmatter).displayName).toBe("Example");
    expect(body).toBe("# Body");
    expect(raw.startsWith("\uFEFF")).toBe(true);
  });

  it.each([
    "---\nname: demo\nname: another\n---\n",
    "---\nname: demo\nmetadata:\n  key: a\n  key: b\n---\n",
    "---\nname: demo\ndescription: &a test\nmetadata: {copy: *a}\n---\n",
    "---\n[demo]\n---\n",
    "---\nname: demo\n",
    "---",
    "---\nname: demo\ndescription: " + "x".repeat(16384) + "\n---\n",
  ])("rejects malformed, ambiguous or excessive frontmatter (%s)", raw => {
    expect(() => parseFrontmatter(raw)).toThrow();
  });

  it.each([
    {name: "Bad-name", description: "test"},
    {name: "bad--name", description: "test"},
    {name: "a".repeat(65), description: "test"},
    {name: "demo", description: ""},
    {name: "demo", description: 123},
    {name: "demo", description: "x".repeat(1025)},
    {description: "missing identity"},
    {name: "demo", description: "test", metadata: []},
    {name: "demo", description: "test", metadata: {version: 2}},
    {name: "demo", description: "test", metadata: {nested: {value: "x"}}},
    {name: "demo", description: "test", compatibility: ""},
    {name: "demo", description: "test", compatibility: "x".repeat(501)},
    {name: "demo", description: "test", compatibility: ["git"]},
    {name: "demo", description: "test", license: 123},
    {name: "demo", description: "test", "allowed-tools": ["read"]},
    {name: "demo", description: "test", "disable-model-invocation": "true"},
  ])("rejects invalid standard declarations (%j)", meta => {
    expect(isStandardManifest(meta)).toBe(true);
    expect(() => validateSkillSummary(meta)).toThrow();
  });

  it("accepts valid optional fields and preserves the management explicit-only restriction", () => {
    const meta = {name: "demo", description: "test", license: "MIT", compatibility: "Requires git",
      "allowed-tools": "Read Bash(git:*)", metadata: {"disable-model-invocation": "true", author: "community"}};
    expect(validateSkillSummary(meta)).toEqual({name: "demo", description: "test", disableModelInvocation: true});
    expect(projectSkillMetadata(meta)["disable-model-invocation"]).toBe("true");
    expect(validateSkillSummary({...meta, "disable-model-invocation": false}).disableModelInvocation).toBe(false);
    expect(projectSkillMetadata(meta).author).toBe("community");
  });

  it("retains explicit legacy id format without accepting an incorrect directory identity", () => {
    const {frontmatter} = parseFrontmatter("---\nid: legacy\nname: legacy\ndescription: Test\nallowedTools: [read, terminal]\n---\n");
    expect(isStandardManifest(frontmatter)).toBe(false);
    expect(projectSkillMetadata(frontmatter).allowedTools).toBe('["read","terminal"]');
    expect(() => validateSkillSummary(frontmatter, "another", true)).toThrow();
    expect(validateSkillSummary(frontmatter, "legacy", true).name).toBe("legacy");
  });

  it("only exposes summaries, escapes XML and filters explicit-only skills", () => {
    const prompt = formatSkillCatalog([
      {name: "visible", description: '<skill> & "quoted" \'text\'', disableModelInvocation: false},
      {name: "hidden", description: "private content", disableModelInvocation: true},
    ]);
    expect(prompt).toContain("&lt;skill&gt; &amp; &quot;quoted&quot; &apos;text&apos;");
    expect(prompt).toContain("skill://visible/SKILL.md");
    expect(prompt).not.toContain("private content");
    expect(formatSkillCatalog([])).toBe("");
  });
});
