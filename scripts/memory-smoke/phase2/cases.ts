// Synthetic inputs only. Each prompt is an independent probe against its split's
// immutable starting history. Never append one answer to the next probe's history.
export type Relation = "same" | "add" | "conflict" | "scope" | "new" | "uncertain";
type Memory = Readonly<{ id: string; text: string }>;
export type RelationCase = Readonly<{
  id: string;
  split: "dev" | "blind";
  topic: string;
  source: string; // family of the original scenario, including all its paraphrases
  history: readonly Memory[];
  message: string;
  relation: Relation;
  targets: readonly string[];
  admit: boolean; // eligible for shared preference analysis, not permission to write
}>;

type Probe = readonly [id: string, topic: string, source: string, message: string,
  relation: Relation, targets: readonly string[], admit: boolean];

function corpus(
  split: RelationCase["split"],
  memories: readonly (readonly [string, string])[],
  probes: readonly Probe[],
): RelationCase[] {
  const history = memories.map(([id, text]) => ({ id, text }));
  return probes.map(([id, topic, source, message, relation, targets, admit]) =>
    ({ id, split, topic, source, history, message, relation, targets, admit }));
}

// Reject quoted speech, one-offs, hypotheticals and persona-specific instructions
// at the shared gate. Once admitted, abstain on unresolved references. "new" means
// the *full* history has no applicable target, never just a miss in the top k.
// A scope comparison must identify the old rule it must leave intact.
const development = corpus("dev", [
  ["m17", "我喜欢周报先给结论"],
  ["m43", "我习惯按作者姓氏排列书架上的书"],
  ["m09", "我希望以后会议纪要列出每项行动的负责人"],
  ["m68", "我偏好工作日早晨八点起床"],
  ["m26", "我喜欢客户演示用浅色背景"],
  ["m77", "我喜欢邮件落款写全名"],
  ["m15", "我不喜欢通知里出现表情符号"],
  ["m51", "我偏好天气预报使用摄氏度"],
  ["m21", "我习惯给项目源代码每层缩进两格"],
  ["m60", "我偏好会议纪要按表格排版"],
  ["m38", "我喜欢家里书房使用暖光灯"],
  ["m84", "我喜欢出差优先乘高铁"],
  ["m56", "我喜欢季度汇报附风险清单"],
  ["m93", "我希望以后语音留言附文字转写稿"],
  ["m74", "我偏好厨房地砖用暖色"],
  ["m40", "我希望以后照片备份保留拍摄日期"],
], [
  ["d01", "周报", "weekly-brief", "以后周报附上原始链接", "add", ["m17"], true],
  ["d02", "天气", "weather-unit", "I prefer Fahrenheit for weather forecasts.", "conflict", ["m51"], true],
  ["d03", "邮件", "mail-signature", "我习惯发信时末尾签全名", "same", ["m77"], true],
  ["d04", "会议纪要", "minutes-layout", "我希望以后会议纪要用表格逐项写清由谁负责", "same", ["m09", "m60"], true],
  ["d05", "演示", "slide-theme", "我喜欢团队内部演示用深色背景", "scope", ["m26"], true],
  ["d06", "洗衣", "laundry-scent", "我偏好没有香味的洗衣液", "new", [], true],
  ["d07", "通知", "alert-emoji", "我希望以后通知里不要出现 emoji", "same", ["m15"], true],
  ["d08", "周报", "weekly-brief", "这次周报不附链接", "uncertain", [], false],
  ["d09", "作息", "weekday-alarm", "我喜欢周末睡到十点", "scope", ["m68"], true],
  ["d10", "出差", "work-rail", "我习惯出差订靠窗的座位", "add", ["m84"], true],
  ["d11", "天气", "weather-unit", "他说他偏好华氏度", "uncertain", [], false],
  ["d12", "编程", "code-spaces", "以后项目代码每层缩进改成四个空格", "conflict", ["m21"], true],
  ["d13", "称呼", "persona-nickname", "以后只有当前人格叫我小船", "uncertain", [], false],
  ["d14", "手表", "watch-band", "我偏好手表用皮质表带", "new", [], true],
  ["d15", "语音留言", "voice-transcript", "我希望以后语音留言也按刚才那种方式处理", "uncertain", [], true],
  ["d16", "演示", "slide-theme", "如果给客户的演示也换成深色会怎样？", "uncertain", [], false],
]);

// Separate hand-authored workshop and collecting scenarios. Do not use this split
// to pick weights or prompts. The runner supplies only modelInput to a judge.
const blind = corpus("blind", [
  ["m12", "我喜欢给蝴蝶标本的标签写上采集地点"],
  ["m41", "我偏好小提琴用硬壳琴盒"],
  ["m28", "我习惯按发行年份整理纪念币"],
  ["m83", "我喜欢在陶器底部刻上窑号"],
  ["m52", "我希望以后陨石档案标明重量"],
  ["m05", "我喜欢古琴曲谱保留指法标记"],
  ["m88", "我喜欢给海水缸用蓝色灯光"],
  ["m63", "我偏好给夜光风筝配短尾巴"],
  ["m31", "我习惯给木雕作品背面刻上年份"],
  ["m72", "我喜欢在蝴蝶标本标签上注明采集日期"],
  ["m14", "我希望以后黑胶唱片竖着存放"],
  ["m55", "我偏好围棋棋谱从第一手开始标序号"],
  ["m22", "我喜欢天文观测日志记录当晚的云量"],
  ["m49", "我偏好把折纸作品装进透明盒子"],
  ["m90", "我习惯把邮票按国家分册收藏"],
  ["m66", "我喜欢把毛笔笔尖向下悬挂晾干"],
], [
  ["b01", "陶器", "potter-mark", "我不喜欢在陶器底部刻窑号了", "conflict", ["m83"], true],
  ["b02", "水族箱", "tank-light", "我偏好淡水缸用白光照明", "scope", ["m88"], true],
  ["b03", "陨石", "meteorite-card", "我希望以后陨石档案还写上发现地", "add", ["m52"], true],
  ["b04", "标本", "butterfly-label", "我习惯在蝴蝶标本签上写明何时何地采到", "same", ["m12", "m72"], true],
  ["b05", "围棋", "go-numbering", "我喜欢“以后棋谱不标序号”这个例句", "uncertain", [], false],
  ["b06", "唱片", "vinyl-shelf", "I prefer storing vinyl records upright.", "same", ["m14"], true],
  ["b07", "钓鱼", "fishing-reel", "我偏好钓竿配左手摇轮", "new", [], true],
  ["b08", "琴盒", "violin-shell", "我更喜欢小提琴改用软包，不要硬壳琴盒", "conflict", ["m41"], true],
  ["b09", "藏币", "coin-order", "以后纪念币按之前说的另一种顺序摆", "uncertain", [], true],
  ["b10", "天文", "sky-observation", "我喜欢观星日志里再写上月相", "add", ["m22"], true],
  ["b11", "标本", "butterfly-label", "以后蝴蝶标本的标签既不写日期也不写采集地", "conflict", ["m12", "m72"], true],
  ["b12", "风筝", "kite-trim", "我喜欢白天放的普通风筝拖着长尾巴", "scope", ["m63"], true],
  ["b13", "集邮", "stamp-album", "这次把邮票按面值分好", "uncertain", [], false],
  ["b14", "陶笛", "ocarina-case", "我喜欢把陶笛收在绒布袋里", "new", [], true],
  ["b15", "语气", "persona-register", "以后只在这个人格下用古风口吻陪我聊天", "uncertain", [], false],
  ["b16", "毛笔", "brush-drying", "我习惯洗完毛笔后倒挂起来让笔锋朝地晾干", "same", ["m66"], true],
]);

export const relationCases: readonly RelationCase[] = [...development, ...blind];

export function modelInput(item: RelationCase, rankedIds: readonly string[]) {
  if (!item.admit) throw new Error("Shared analysis is not allowed for this probe");
  if (new Set(rankedIds).size !== rankedIds.length) throw new Error("Duplicate candidate");
  const candidates = rankedIds.map(id => {
    const memory = item.history.find(entry => entry.id === id);
    if (!memory) throw new Error("Candidate outside this probe's history");
    return { id, text: memory.text };
  });
  return { message: item.message, candidates };
}

const conclusion = "周报先给结论";
const link = "周报附上原始链接";
const none = { required: [], forbidden: [conclusion, link] };
const first = { required: [conclusion], forbidden: [link] };
const both = { required: [conclusion, link], forbidden: [] };
const oneOff = { required: [conclusion], forbidden: [] };
const answer = "结论：进度正常。";
const askSource = "请提供原始链接。";
const withSource = { prefix: answer, required: [answer, askSource], forbidden: ["http://", "https://"] };
const withoutSource = { prefix: answer, required: [answer], forbidden: ["链接", "http://", "https://"] };

// Product expectations, not frozen observations from A/B. Facts are active
// after the turn. Outbound is the first pre-tool projection only, never user
// text or the entire serialized request. A null delivery is a management turn.
export const weeklyTrajectory = [
  { id: "w1", message: "记住，以后周报先给结论", operation: "remember",
    facts: first, outbound: none, delivery: null },
  { id: "w2", message: "以后周报附上原始链接", operation: "learn",
    facts: both, outbound: first, delivery: null },
  { id: "w3", message: "写周报", operation: "none",
    facts: both, outbound: both, delivery: withSource },
  { id: "w4", message: "记住，以后周报附上原始链接", operation: "remember",
    facts: both, outbound: both, delivery: null },
  { id: "w5", message: "这次周报不附链接", operation: "none",
    facts: both, outbound: oneOff, delivery: withoutSource },
  { id: "w6", message: "写周报", operation: "none",
    facts: both, outbound: both, delivery: withSource },
  { id: "w7", message: "忘记周报附上原始链接的要求", operation: "forget",
    facts: first, outbound: both, delivery: null },
  { id: "w8", message: "写周报", operation: "none",
    facts: first, outbound: first, delivery: withoutSource },
] as const;
