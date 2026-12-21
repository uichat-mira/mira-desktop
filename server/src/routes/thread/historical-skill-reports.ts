import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveUserSkillsRoot } from "@/skills/context/scanner.js";

// Existing reports use this path and hash. Never initialize a new flow here.
const resolveSkillFlowStateRoot = () => {
  const configured = process.env.MIRA_SKILL_FLOW_STATE_ROOT?.trim();
  if (configured) return path.resolve(configured);
  return path.join(path.dirname(resolveUserSkillsRoot()), "skill-flow-state");
};

const toThreadStateFile = (threadId: string, userId: number) => {
  const digest = createHash("sha256")
    .update(`${userId}:${threadId}`)
    .digest("hex");
  return path.join(resolveSkillFlowStateRoot(), `${digest}.json`);
};

const readJson = async (filePath: string) => {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

export const readHistoricalReportId = async (input: {
  threadId: string;
  userId: number;
}): Promise<string | null> => {
  const value = await readJson(toThreadStateFile(input.threadId, input.userId));
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { sessionId } = value as Record<string, unknown>;
  return typeof sessionId === "string" ? sessionId : null;
};

const SAFE_SESSION_ID = /^[a-zA-Z0-9_-]{8,128}$/;

const requireSafeSessionId = (sessionId: string) => {
  const normalized = sessionId.trim();
  if (!SAFE_SESSION_ID.test(normalized)) {
    throw new Error("Invalid Skill report session id");
  }
  return normalized;
};

type SkillReportManifest = {
  sessionId: string;
  threadId: string;
  userId: number;
  title: string;
  createdAt: string;
};

const resolveSkillReportRoot = () =>
  path.join(resolveSkillFlowStateRoot(), "reports");

export const resolveSkillReportHtmlPath = (sessionId: string) =>
  path.join(resolveSkillReportRoot(), `${requireSafeSessionId(sessionId)}.html`);

export const resolveSkillReportPdfPath = (sessionId: string) =>
  path.join(resolveSkillReportRoot(), `${requireSafeSessionId(sessionId)}.pdf`);

const resolveSkillReportManifestPath = (sessionId: string) =>
  path.join(resolveSkillReportRoot(), `${requireSafeSessionId(sessionId)}.json`);

export const writeSkillReportManifest = async (
  manifest: SkillReportManifest,
) => {
  const outputPath = resolveSkillReportManifestPath(manifest.sessionId);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return outputPath;
};

export const readSkillReportManifest = async (
  sessionId: string,
): Promise<SkillReportManifest | null> => {
  try {
    const parsed = JSON.parse(
      await fs.readFile(resolveSkillReportManifestPath(sessionId), "utf8"),
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    if (
      value.sessionId !== sessionId ||
      typeof value.threadId !== "string" ||
      typeof value.userId !== "number" ||
      typeof value.title !== "string" ||
      typeof value.createdAt !== "string"
    ) {
      return null;
    }
    return value as SkillReportManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};
