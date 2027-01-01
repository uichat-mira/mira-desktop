import { z } from "zod";
import { decidePreferenceScope } from "./preference-scope.js";
import type { MemoryRecord } from "./types.js";

const phrase = z.string().trim().min(1).max(500);
export const memoryToolInput = z
  .object({
    action: z.enum(["remember", "correct", "forget", "source"]),
    query: phrase.optional(),
    content: phrase.optional(),
    kind: z.enum(["preference", "constraint", "fact", "decision"]).optional(),
  })
  .strict();

type Input = z.infer<typeof memoryToolInput>;
const literal = (s: string) =>
  s
    .trim()
    .replace(/[。！!.]+$/u, "")
    .replace(/\s+/gu, "");
const key = (s: string) => literal(s).normalize("NFKC").toLowerCase();
export const rememberCommand =
  /^(?:请|帮我|麻烦你)?(?:记住|记下|记得|请记住|remember\b|save my\b)[，,：:\s]*/iu;
const forget = /^(?:请|帮我|麻烦你)?(?:忘记|忘掉|删除|不再记住|forget\b|remove my\b)/iu;
const correction =
  /(?:改成|改为|更正为|更正成|调整为|更新为|换成|纠正为|change .+ to |update .+ to )/iu;
const ongoing =
  /^(?:请)?(?:以后|今后|从现在起|往后|每次|始终|一直|默认|长期|always\b|from now on\b)[，,：:\s]*/iu;
const limit = /限额|限流|频率|速率|配额|每(?:秒|分|小时|天|日).{0,14}次|rate limit|quota/iu;
const signature = /签名|签署|sign(?:ature)?\b/iu;
const sourceQuestion =
  /为什么|怎么记|来源|依据|哪(?:里|次)|原话|谁说|什么时候|why\b|source\b|where\b/iu;

// Bind a named limit to its subject. Overlapping units or the last
// character of a project name do not identify the same rule.
function limitSubject(text: string) {
  const match = text
    .replace(rememberCommand, "")
    .replace(forget, "")
    .replace(ongoing, "")
    .replace(/^(?:请)?(?:将|把)?/u, "")
    .match(/^(.+?)(?:的)?(?:每(?:分钟|秒|小时|天|日)|限额|限流|频率|速率|配额)/u);
  if (!match) return;
  const topic = key(match[1]);
  if (topic.length < 2 || /^(?:这条|该条|这个|这项|之前|原来|上次|那条|这个项目)$/u.test(topic))
    return;
  return topic;
}

export function relatedSignature(limitText: string, candidate: string) {
  if (!limit.test(limitText)) return false;
  const topic = limitSubject(limitText);
  return !!topic && signature.test(candidate) && key(candidate).includes(topic);
}

function terms(text: string) {
  const result = new Set<string>();
  for (const [, word, han] of text
    .toLowerCase()
    .matchAll(/([a-z][\w-]{2,})|(?=([\p{Script=Han}]{2}))/gu)) {
    const term = word || han;
    if (
      !/^(以后|这条|这个|之前|以前|我的|我们|关于|记住|每次|记得|默认|要求|忘记|每分|分钟|限额|更新|更正|改成|改为|写得|please|remember|forget|this|the|change|from|now|why|limit|per|minute)$/u.test(
        term,
      )
    )
      result.add(term);
  }
  return result;
}

function writeProposal(
  action: "remember" | "correct",
  input: Input,
  text: string,
  direct: MemoryRecord[],
  overlaps: (value: string) => boolean,
) {
  if (action === "remember" && !rememberCommand.test(text) && !ongoing.test(text)) return;
  const body = text.replace(rememberCommand, "").replace(/[。！!]+$/u, "").trim();
  const instruction = body.replace(ongoing, "").trim();
  // A leading duration can also be part of a noun. A short tool echo
  // never selects what gets displayed or saved.
  const content = action === "correct"
    ? body.replace(correction, (match, start) => {
        if (/[a-z]/i.test(match)) return match;
        return /\s/u.test(body.charAt(start - 1) + body.charAt(start + match.length)) ? "" : " ";
      }).trim()
    : body;
  const echo = input.content && literal(input.content);
  if (echo && ![body, instruction, content].some(value => literal(value) === echo)) return;
  if (content.length < 4 || content.length > 500) return;
  if (direct.some((r) => key(r.content) === key(content))) return;

  // Hints only narrow suggestions. No match can change the proposed action.
  const index = action === "correct" ? instruction.search(correction) : -1;
  const subject = index > 0
    ? key(instruction.slice(0, index).replace(/^(?:请)?(?:将|把)?/u, ""))
    : "";
  const matches = direct.filter((row) => {
    const value = key(row.content);
    return subject ? value.includes(subject) : overlaps(value);
  });
  return { action, matches, content, kind: input.kind ?? "preference" };
}

// The model proposes a verb and a short subject. Only the current author's
// own words can supply an instruction or a new value.
export function resolveMemoryIntent(
  input: Input,
  original: string,
  current: MemoryRecord[],
  recent: string[],
  decision = decidePreferenceScope(original),
) {
  const text = original.trim();
  if (
    !text ||
    text.length > 1000 ||
    /[\r\n\x60‘’“”「」『』"<>]|(?:引用|转述|翻译|复述|举例|例句|示例|原文|工具(?:返回|输出)|提示词|助手说|不要记|别记|无需记|不用记|不要忘|别忘|不要改|不必记|本次|这次|仅这|只在|这一回|临时|this time|just for|don't |do not )/iu.test(
      text,
    )
  )
    return;
  const { action } = input;
  if (action === "source") {
    if (!sourceQuestion.test(text)) return;
  } else if (
    /[?？]|(?:吗|么|如何|能否|是否|为什么|如果|假如|例如|比如|据说|让我看看|帮我写|说[,:：])/iu.test(
      text,
    )
  )
    return;
  if ((action === "forget") !== forget.test(text)) return;
  const direct = current.filter((r) => !r.support);
  const query = input.query && key(text).includes(key(input.query)) ? key(input.query) : "";
  const hints = [...terms(text.replace(rememberCommand, "").replace(forget, "").replace(ongoing, ""))];
  const overlaps = (value: string) =>
    (query.length >= 2 && value.includes(query)) || hints.some((term) => value.includes(term));

  if (action === "remember" || action === "correct") {
    if (decision.scope !== "shared" && decision.scope !== "review") return;
    return writeProposal(action, input, text, direct, overlaps);
  }

  const rate = limit.test(text);
  const sign = signature.test(text);
  const subject = rate && action !== "source" ? limitSubject(text) : undefined;
  const related = direct.filter((row) => {
    const value = key(row.content);
    if (rate && !sign && !limit.test(row.content)) return false;
    if (sign && !rate && !signature.test(row.content)) return false;
    return subject ? value.includes(subject) : overlaps(value);
  });
  let matches = related;
  if (
    !matches.length &&
    !subject &&
    (rate || sign) &&
    /这条|这个|该|那条|这项|之前|怎么|为什么|(?:忘记|忘掉|删除)(?:限额|签名)/u.test(text)
  ) {
    matches = direct.filter((r) => (rate ? limit.test(r.content) : signature.test(r.content)));
  }
  if (
    !matches.length &&
    action === "source" &&
    /这样|这条|这么|这个|那条|this\b/iu.test(text)
  ) {
    const recentId = recent
      .slice()
      .reverse()
      .find((id) =>
        direct.some((r) =>
          r.sources.some((s) => s.type === "conversation" && s.assistantMessageId === id),
        ),
      );
    matches = recentId
      ? direct.filter((r) =>
          r.sources.some((s) => s.type === "conversation" && s.assistantMessageId === recentId),
        )
      : direct;
  }
  return { action, matches };
}
