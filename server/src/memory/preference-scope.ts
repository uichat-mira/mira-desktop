import { createHash } from "node:crypto";

type Scope =
  | { scope: "shared"; fragment: { start: number; end: number } }
  | { scope: "persona"; target?: string }
  | { scope: "choose"; everyone?: true }
  | { scope: "once" | "mixed" | "defer" | "review" };

const oneTurn =
  /这次|本次|这回|这一回|这一次|这一轮|本轮|仅这|临时|暂时|一次性|\b(?:this time|just for|only once|temporary)\b/iu;
const reported =
  /[\r\n\x60‘’“”「」『』"<>《》?？]|'[^']+'|[吗么呢][。！!]*$|引用|转述|翻译|复述|举例|例句|示例|原文|提示词|据说|假[如设装]|如果|比如|例如|可能|能否|是否|(?:工具|助手|模型|摘要|历史)(?:返回|输出|说|中|里|[：:])|(?:他|她|你|有人)说(?!话)|说[,:：]|(?:不要|不必|不想|别|无需|不用|不再|不)(?:再|让|要)?(?:记|保存|记录|称|叫|喊|改)|\b(?:maybe|if|suppose|example|quote|said|do not|don't|never)\b/iu;
const prefix =
  /^(?:请|帮我|麻烦你)?(?:记住|记下|记得|remember\b|save my\b)?[，,：:\s]*(?:以后|今后|从现在起|往后|每次|始终|一直|默认|长期|always\b|from now on\b)?[，,：:\s]*(?:请|让)?/iu;
const everyone =
  /^(?:(?:所有|全部|任何|任意|每个|各个)的?(?:人格|角色)|全局(?:通用|生效|适用|偏好|称呼|记住|(?=叫我|[:,]))|(?:无论|不论|不管)(?:用|换成|是)?(?:哪个|什么)人格|(?:all|every) personas?\b)/iu;
const address =
  /(?:叫|喊)我(?!开会|起床|参加|回来|去|来|帮忙|一下)|称呼我|称我|怎么称呼|对我的称呼|清空称呼|清除称呼|沿用通用称呼|恢复默认称呼|昵称|自称|\b(?:address me as|refer to me as|call me (?!back\b|at\b|when\b|after\b|before\b|on\b|in\b|for\b|tomorrow\b|today\b|every\b|\+?\d))/iu;
const conversation =
  /说话|(?:跟我|和我|对我)(?:聊天|交流|相处)|反驳|不同意我|提(?:出)?(?:异议|意见)|有分歧|意见不一致|\b(?:your tone|speak to me|disagree with me)\b/iu;
const personaContext = /(?:这个|当前|其他|别的|该|另一个)(?:人格|角色)|当你是|扮演|以.{1,20}(?:身份|口吻)|切换到.{1,20}(?:人格|角色)/u;
const particular = /只有|仅有|只在|仅在|只限|仅限|只让|仅让|\bonly\b/iu;
const named =
  /^(?:只有|仅有|只在|仅在|只限|仅限|只让|仅让)?([\p{L}\d_-]{1,32}?)(?:这里|那里|这个人格|这个角色)?(?:可以|能|才|会)?(?:叫我|喊我|称呼我|称我为|自称|的语气|(?:跟我|和我|对我)?说话|提(?:出)?意见|有分歧)/u;

const compound = /(?:[,;:。!、]|\.(?!\d))\s*\S|但是|不过|除外|例外|除非|同时|另外|然后|\b(?:but|then|except)\b/iu;
export const ownerPreference =
  /^(?:我(?:个人)?(?:一直|通常|平时|一贯|更|比较|习惯性地)?(?:喜欢|偏好|习惯|倾向于|不喜欢)|我的(?:习惯|偏好)是|I (?:usually |always )?(?:prefer|like|dislike)\b)/iu;

export function universalSetting(text: string) {
  return text.replace(everyone, "").replace(/^[，,：:\s]*(?:都|一律|统一|请|应当|要)*/u, "").trim();
}

// A statement about the owner is autonomous only if its object doesn't
// depend on who was speaking. References to conversational participants,
// assignments of names, and passive or implicit addresses must wait.
const relational =
  /[我你您他她咱被]|人格|角色|口吻|称呼|叫|喊|聊天|交流|相处|\b(?:i|we|you|me|us|my|our|your|mine|yours|they|their|them|he|she|his|her|him|being|be|personas?)\b/iu;
const canonical = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

function statementScope(body: string, participants: readonly string[]) {
  const subject = body.replace(ownerPreference, "").replace(/[。！!.]+$/u, "").trim();
  if (!subject || !/\p{L}/u.test(subject) || compound.test(subject) || relational.test(subject))
    return "defer";
  const statementKey = canonical(subject);
  if (participants.some(name => statementKey.includes(canonical(name)))) return "defer";
  if (/^(?:这|那|谁|都|更|再|只要|所有|每个)/u.test(subject)) return "defer";

  // Duration can qualify a request but never proves whom it governs.
  // Only a direct statement of the owner's own preference is eligible
  // without a separate decision. A review carries no writable fragment.
  return ownerPreference.test(body) ? "shared" : "review";
}

// A named target is a hint for owner confirmation, never an instance ID.
// Only a complete, unambiguous shared statement gets a writable UTF-16 range.
// Do not extract a permissive clause from a mixed or quoted instruction.
export function decidePreferenceScope(original: string, participants: readonly string[] = []): Scope {
  const text = original.trim();
  if (!text || text.length > 1000 || /[\p{Cc}\p{Cf}]/u.test(text)) return { scope: "defer" };
  // Normalize only for recognition, never for the source hash or content.
  const normalized = text.normalize("NFKC").replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, "$1");
  if (reported.test(normalized)) return { scope: "defer" };
  if (oneTurn.test(normalized)) return { scope: "once" };
  const body = normalized.replace(prefix, "").trim();
  const global = everyone.test(body);
  const instruction = body.replace(everyone, "").replace(/^[,:\s]+/u, "");
  const personal = address.test(body) || conversation.test(body) || /语气/u.test(body);
  const local = personaContext.test(body) || (personal && particular.test(body)) ||
    /^(?:只在|仅在).{1,32}?(?:这里|那里|人格|角色)/u.test(body);
  if (personal || local || global) {
    if ((global && (local || /^(?:里|中|之中|除了)/u.test(instruction))) ||
        compound.test(instruction))
      return { scope: "mixed" };
    // A global request is still a proposal to the owner. It cannot grant learning.
    if (global) return personal ? { scope: "choose", everyone: true } : { scope: "defer" };

    const target = instruction.match(named)?.[1];
    if (target && !/^(?:你|您|我|用|以|说|对|跟|和|都|请|要|就|可以|当前|这个|其他)/u.test(target))
      return { scope: "persona", target };
    return { scope: local ? "persona" : "choose" };
  }
  const scope = statementScope(body, participants);
  if (scope !== "shared") return { scope };
  const start = original.length - original.trimStart().length;
  return { scope: "shared", fragment: { start, end: start + text.length } };
}

export function bindPreferenceScope(userMessageId: string, original: string, participants?: readonly string[]) {
  return {
    userMessageId,
    revision: createHash("sha256").update(original).digest("hex"),
    ...decidePreferenceScope(original, participants),
  };
}
