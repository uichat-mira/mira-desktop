import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

test("the public package has no runtime dependencies or imports outside src", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    assert.deepEqual(Object.keys(manifest[field] ?? {}), []);
  }
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true }).filter((name) => name.endsWith(".ts"))) {
    const url = new URL(file, src);
    const source = readFileSync(url, "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      assert.ok(fileName.startsWith(".") && new URL(fileName, url).href.startsWith(src.href),
        file + " imports " + fileName);
    }
  }
});
