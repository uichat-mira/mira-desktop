import { z } from "zod";
import { dateTime, purposeSchema, ruleSchema, scheduleClock } from "./clock";
import { resolveWorkspaceTarget, workspaceResourceKey } from "@/services/workspace-files.service";
import { badRequest } from "@/utils/route-errors";

const id = z.string().trim().min(1).max(128);
const target = z
  .object({
    source: z
      .object({
        threadId: id,
        reference: z
          .object({ messageId: id, href: z.string().max(8192) })
          .strict()
          .optional(),
      })
      .strict(),
    scopeKey: z.string().regex(/^[a-f0-9]{64}$/),
    relativePath: z.string().min(1).max(8192),
  })
  .strict();

export const scheduleFields = z
  .object({
    title: z.string().trim().min(1).max(160),
    instructions: z.string().trim().min(1).max(16000),
    purpose: purposeSchema,
    rule: ruleSchema,
    deadline: dateTime.optional(),
    workspace: target.optional(),
    model: id.optional(),
    notification: z.enum(["local", "silent"]).default("local"),
  })
  .strict();

export const definitionSchema = scheduleFields.superRefine((p, ctx) => {
  const reject = (message: string) => ctx.addIssue({ code: "custom", message });
  if (p.purpose === "monitor" && !p.workspace) reject("Monitor requires a workspace source");
  if (p.purpose === "reminder" && (p.workspace || p.model))
    reject("Reminders run without a workspace or model");
  if (p.deadline && (p.rule.kind !== "once" || Date.parse(p.deadline) < Date.parse(p.rule.start)))
    reject("Deadline requires a one-time plan and cannot precede its start");
});
export type Definition = z.infer<typeof definitionSchema>;

export async function validateSource(owner: number, p: Definition, requireFile = false) {
  if (!p.workspace) return;
  const target = await resolveWorkspaceTarget({ ...p.workspace, userId: owner });
  if (p.purpose === "monitor" && target.node.kind !== "file")
    throw badRequest("Select a file for monitoring");
  if (
    requireFile &&
    (!target.stat.isFile() ||
      target.stat.nlink !== 1 ||
      target.target.relativePath.trim() !== target.target.relativePath ||
      target.target.relativePath.startsWith("skill:"))
  )
    throw badRequest("请选择工作区内的普通文本文件，不能使用目录或链接。");
  return workspaceResourceKey(target);
}

export function preview(p: Definition, now: number, available?: (at: number) => boolean) {
  try {
    return scheduleClock(p.rule).preview(now, available);
  } catch (error) {
    if (error instanceof RangeError) throw badRequest(error.message);
    throw error;
  }
}
