import { createHash } from "node:crypto";

type Scope =
  | { scope: "shared"; fragment: { start: number; end: number }; globalDirective: boolean }
  | { scope: "persona"; target?: string }
  | { scope: "choose" | "once" | "mixed" | "defer" };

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

// A named target is a hint for owner confirmation, never an instance ID.
// Only a complete, unambiguous shared statement gets a writable UTF-16 range.
// Do not extract a permissive clause from a mixed or quoted instruction.
export function decidePreferenceScope(original: string): Scope {
  const text = original.trim();
  if (!text || text.length > 1000 || reported.test(text)) return { scope: "defer" };
  if (oneTurn.test(text)) return { scope: "once" };
  // Normalize only for recognition, never for the source hash or content.
  const body = text.normalize("NFKC")
    .replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, "$1")
    .replace(prefix, "")
    .trim();
  const global = everyone.test(body);
  const instruction = body.replace(everyone, "").replace(/^[,:\s]+/u, "");
  const documentTone = /^(?:周报|报告|公文|文档|邮件)[^,;。!]*语气/u.test(body);
  const personal = address.test(body) || conversation.test(body) ||
    (/语气/u.test(body) && !documentTone);
  const local = personaContext.test(body) || (personal && particular.test(body)) ||
    /^(?:只在|仅在).{1,32}?(?:这里|那里|人格|角色)/u.test(body);
  if (personal || local) {
    if ((global && (local || /^(?:里|中|之中|除了)/u.test(instruction))) ||
        /[,;。!]\s*\S|但是|不过|除外|例外|除非|同时|另外/u.test(instruction))
      return { scope: "mixed" };
    if (!global) {
      const target = instruction.match(named)?.[1];
      if (target && !/^(?:你|您|我|用|以|说|对|跟|和|都|请|要|就|可以|当前|这个|其他)/u.test(target))
        return { scope: "persona", target };
      return { scope: local ? "persona" : "choose" };
    }
  }
  const start = original.length - original.trimStart().length;
  const directive = global && personal &&
    /^(?:都|一律|统一|请|应当|要)*(?:叫我|称呼我|喊我|称我为|自称|call me |address me as )/iu.test(
      instruction,
    );
  return { scope: "shared", globalDirective: directive, fragment: { start, end: start + text.length } };
}

export function bindPreferenceScope(userMessageId: string, original: string) {
  return {
    userMessageId,
    revision: createHash("sha256").update(original).digest("hex"),
    ...decidePreferenceScope(original),
  };
}
