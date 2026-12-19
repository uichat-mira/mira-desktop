import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getTestArtifactDir } from "./test-support/artifacts.js";
import {
  applyWorkspaceEnvBootstrap,
  findWorkspaceRoot,
} from "./bootstrap-env.js";

const touchedEnvKeys = ["MIRA_TEST_BOOTSTRAP_PATH", "MIRA_TEST_BOOTSTRAP_RUNTIME"];

afterEach(() => {
  for (const key of touchedEnvKeys) {
    delete process.env[key];
  }
});

describe("bootstrap-env", () => {
  it("finds the workspace root by walking up to a sentinel file", async () => {
    const tempRoot = await fs.mkdtemp(path.join(getTestArtifactDir("workspace"), "bootstrap-env-"));
    const nestedDir = path.join(tempRoot, "packages", "server");
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.writeFile(path.join(tempRoot, "runtime.config.cjs"), "module.exports = {};\n");

    expect(findWorkspaceRoot(nestedDir)).toBe(tempRoot);
  });

  it("loads root .env values into process.env", async () => {
    const tempRoot = await fs.mkdtemp(path.join(getTestArtifactDir("workspace"), "bootstrap-env-"));
    const nestedDir = path.join(tempRoot, "server");
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.mkdir(path.join(tempRoot, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "package.json"),
      JSON.stringify({ name: "bootstrap-env-test" }),
    );
    await fs.copyFile(
      path.join(process.cwd(), "..", "scripts", "load-local-env.cjs"),
      path.join(tempRoot, "scripts", "load-local-env.cjs"),
    );
    await fs.writeFile(
      path.join(tempRoot, ".env"),
      [
        "MIRA_TEST_BOOTSTRAP_PATH=D:\\models\\raw",
        "MIRA_TEST_BOOTSTRAP_RUNTIME=D:\\runtime\\onnx",
      ].join("\n"),
    );

    applyWorkspaceEnvBootstrap(nestedDir);

    expect(process.env.MIRA_TEST_BOOTSTRAP_PATH).toBe("D:\\models\\raw");
    expect(process.env.MIRA_TEST_BOOTSTRAP_RUNTIME).toBe("D:\\runtime\\onnx");
  });
});
