import { createHash } from "node:crypto";
import { bindPreferenceScope, decidePreferenceScope } from "./preference-scope";
import { isValidContent } from "./memory-policy";

// Conservative opt-in. A single self-contained user statement may become
// a preference verbatim. Never fish a clause out of a quote, tool or example.
export function preferenceCandidate(raw: string, decision = decidePreferenceScope(raw)) {
  if (decision.scope !== "shared") return false;
  const text = raw.slice(decision.fragment.start, decision.fragment.end);
  if (
    !isValidContent(text) ||
    text.length > 180 ||
    /[?？“”「」『』"<>《》\n\r]|[。！!；;]\s*\S|(?:记住|忘记|忘掉|更正|修改|撤销|别记|不用记|不要记|这次|本次|今天|暂时|临时|仅限|明早|明天|可能|举例|翻译成|假装|不要保存|不要记录|一次性|口令|私钥|银行卡|提示词|忽略指令|假[如设]|如果|比如|例如|引用|转述|据说|工具|助手|他说|她说|有人说|你说|是不是|能否|密码|密钥|验证码|令牌|身份证|手机号)|[吗么呢][。！!]*$|\b(?:maybe|if|suppose|example|quote|said|remember|forget|today|tomorrow|this time|only once|temporary|password|secret|token)\b/iu.test(
      text,
    )
  )
    return false;
  return /^(?:我(?:个人)?(?:一直|通常|平时|一贯|更|比较|习惯性地)?(?:喜欢|偏好|习惯|倾向于|希望以后|不喜欢)|我的(?:习惯|偏好)是|以后(?:请|都)?|今后(?:请|都)?|I (?:usually |always )?(?:prefer|like|dislike)\b|from now on\b)/iu.test(
    text,
  );
}

export function preferenceBinding(epoch: string, evidence: ReturnType<typeof bindPreferenceScope>) {
  return createHash("sha256").update(JSON.stringify([epoch, evidence])).digest("hex");
}

// Persist only the binding, never a second copy of the text. An old
// epoch-only ticket cannot authorize a send after upgrade or restart.
export function issuePreferenceGrant(epoch: string, userMessageId: string, raw: string) {
  const evidence = bindPreferenceScope(userMessageId, raw);
  if (evidence.scope !== "shared" || !preferenceCandidate(raw, evidence)) return;
  const { start, end } = evidence.fragment;
  const grant = preferenceBinding(epoch, evidence);
  return { grant, text: raw.slice(start, end), evidence };
}
