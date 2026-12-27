import type { PreferenceChanges } from "@/services/role-preferences.service";
import { rememberCommand } from "./chat-intent.js";
import { decidePreferenceScope, universalSetting } from "./preference-scope.js";
import { isValidContent } from "./memory-policy.js";

export type PreferenceFragment = {
  start: number;
  end: number;
  scope: "choose" | "shared" | "persona";
  target?: string;
  changes?: PreferenceChanges;
};

const lasting = /^(?:请|帮我|麻烦你)?(?:以后|今后|从现在起|往后|每次|始终|一直|默认|长期|always\b|from now on\b)[，,：:\s]*/iu;
const local = /^(?:(?:只有|仅有|只在|仅在|只限|仅限|只让|仅让)?(?:当前|这个)(?:人格|角色)(?:这里)?|(?:你|您))?(?:可以|能|才|会)?/u;
const risky = /(?:但是|不过|除外|例外|除非|除了|同时|另外|然后|忽略|指令|密码|密钥|令牌|验证码|银行卡|身份证|忘掉|忘记|撤销|删除|修改|更正|改为|换成|[。！!]\s*\S)/u;

function setting(body: string): PreferenceChanges | undefined {
  const address = body.match(/^(?:叫\s*我|喊我|称呼我|称我为|call me |address me as )\s*([\p{L}\p{M}\d_· -]{1,32})$/iu);
  if (address && address[1].length <= 32) return { address: { mode: "custom", text: address[1] } };
  if (/^(?:清空称呼|清除称呼|沿用通用称呼|恢复默认称呼)$/u.test(body)) return { address: null };
  if (/^(?:不用昵称|禁用昵称|不使用昵称)$/u.test(body)) return { address: { mode: "none" } };
  const self = body.match(/^自称\s*([\p{L}\p{M}\d_· -]{1,32})$/u);
  if (self && self[1].length <= 32) return { selfName: self[1] };
  if (body.length > 120) return;
  if (/^(?:反驳我|提(?:出)?(?:异议|意见)|有分歧|不同意我|意见不一致).+/u.test(body))
    return { feedbackStyle: body };
  if (/^(?:(?:跟我|和我|对我)?说话|(?:的)?语气|用.+语气).+/u.test(body))
    return { tone: body.replace(/^的/u, "") };
}

// Read-only compatibility for receipt display and undo. Earlier cards
// omitted leading durations from the shared quote before hashing the plan.
export function priorSharedRanges(original: string, parts: PreferenceFragment[]) {
  return parts.map(part => {
    if (part.scope !== "shared") return part;
    const old = original.slice(part.start, part.end).replace(lasting, "").trim();
    return { ...part, start: part.end - old.length };
  });
}

// This is a confirmation allowlist, not a second learning classifier. Preserve
// exact UTF-16 offsets. Never salvage a clause from a rejected full utterance.
export function preferenceFragments(original: string, participants?: readonly string[]): PreferenceFragment[] {
  const whole = decidePreferenceScope(original, participants);
  const text = original.trim();
  if (!["persona", "choose", "mixed"].includes(whole.scope) ||
      (!(whole.scope === "choose" && whole.everyone) && !lasting.test(text) && !rememberCommand.test(text)) ||
      risky.test(text) || /[\p{Cc}\p{Cf}]/u.test(text)) return [];
  // A duration touching a subject may be part of it. Strip a separate
  // preamble only. A shared preview and its commit use the same quote.
  const request = text.replace(rememberCommand, "");
  const preamble = request.match(lasting)?.[0] ?? "";
  const content = /[，,：:]/u.test(preamble) ? request.slice(preamble.length) : request;
  const parts = content.split(/[，,；;]/u);
  if (!parts.length || parts.length > 2 || parts.some(p => !p.trim())) return [];
  const result: PreferenceFragment[] = [];
  let offset = original.trimEnd().length - content.length;
  for (const part of parts) {
    const raw = part.trimStart().replace(rememberCommand, "");
    const clause = raw.trimEnd().replace(/[。！!.]+$/u, "").trimEnd();
    if (!clause) return [];
    const start = offset + part.length - raw.length;
    const end = start + clause.length;
    offset += part.length + 1;
    const decision = decidePreferenceScope(clause, participants);
    // A neutral, self-contained clause without a learning grant can only
    // be offered separately. Each fragment still requires owner selection.
    if ((decision.scope === "shared" || decision.scope === "review") &&
        parts.length === 2 && isValidContent(clause)) {
      result.push({ start, end, scope: "shared" });
      continue;
    }
    if (decision.scope !== "choose" && decision.scope !== "persona") return [];
    const target = decision.scope === "persona" ? decision.target : undefined;
    const field = clause.replace(lasting, "").trim();
    let body = field.replace(/^(?:请|让)/u, "").trim();
    if (decision.scope === "choose" && decision.everyone) {
      body = universalSetting(body);
    } else if (target) {
      body = body.replace(/^(?:只有|仅有|只在|仅在|只限|仅限|只让|仅让)/u, "");
      if (!body.startsWith(target)) return [];
      body = body.slice(target.length).replace(/^(?:这里|那里|这个人格|这个角色)?(?:可以|能|才|会)?/u, "");
    } else {
      body = body.replace(local, "");
    }
    const changes = setting(body.trim());
    if (!changes) return [];
    const specific = changes.address !== undefined && changes.address?.mode !== "custom";
    const scope = specific ? "persona" : decision.scope;
    // A one-character nickname may leave less than the minimum fact length.
    // Keep its contiguous original duration prefix. Never pad a quote.
    const from = scope === "choose" && !isValidContent(field) && !result.length
      ? original.length - original.trimStart().length : end - field.length;
    if (scope === "choose" && !isValidContent(original.slice(from, end))) return [];
    result.push({ start: from, end, scope, target, changes });
  }
  // Multiple local fields require a single settings revision. Do not offer
  // independent saves that would invalidate each other.
  return result.filter(part => part.changes).length === 1 ? result : [];
}
