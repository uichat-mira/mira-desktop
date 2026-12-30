import { libraryZh } from "./library";
import { editorStudioZh } from "./editorStudio";
import { previewZh } from "./preview";
import { transferZh } from "./transfer";
import { versionsZh } from "./versions";

const roleTranslations = {
  library: libraryZh,
  editorStudio: editorStudioZh,
  examplesEditor: {
    raw: "原文", bubbles: "气泡", original: "原文片段", user: "用户", assistant: "人格",
    addUser: "添加用户发言", addAssistant: "添加人格回复", up: "上移", down: "下移", remove: "删除",
  },
  compare: {
    defaults: "模型默认参数",
    title: "同题对照", model: "选择模型", search: "搜索模型或接入商", empty: "没有可用的模型",
    version: "选择版本", main: "跟随主模型", unavailable: "所选模型不可用，请检查接入商设置。",
    notice: "两组各发 1 次，共 2 次请求。仅发送所选版本与问题，不带前文、相处设置或角色参数。远程模型可能计费。",
    run: "发送 2 次", again: "重新配置", usage: "输入 {{input}} · 输出 {{output}}",
  },
  studio: {
    edit: "编辑",
    toggleLibrary: "切换人格库",
    togglePreview: "切换试聊区",
    start: "开始试聊",
    hint: "可用当前设定试聊。之后的修改不会自动带入。",
    snapshot: "草稿快照 {{number}}",
    changed: "编辑稿已变化。继续提问仍用原设定，切换后会清空本次试聊。",
    switch: "用新稿试聊",
    profile: "角色参数",
    main: "主模型参数",
  },
  preview: previewZh,
  transfer: transferZh,
  versions: versionsZh,
  page: {
    miniTitle: "Persona Studio",
    title: "人格工作室",
    description: "所有人格共享记忆，相处偏好各自独立。",
  },
  budget: {
    title: "人格预算",
    scope: "适用于本机当前账号的所有人格，从下一条对话或试聊消息开始生效。",
    auto: "自动",
    custom: "自定义",
    autoHint: "每轮为回答、问题和前文留出空间后，按模型剩余空间分配人格预算。",
    customHint: "实际预算取上限和模型剩余空间中的较小值。上限过低可能省略部分设定，或导致消息无法发送。",
    limit: "人格上限（tokens）",
    invalid: "请输入有效的正整数。",
    loading: "正在读取人格预算…",
    loadFailed: "无法读取人格预算。",
    retry: "重新读取",
    cancel: "取消",
    save: "保存",
    saving: "正在保存…",
    saved: "人格预算已保存",
    saveFailed: "保存失败，已保留你的修改。请重试。",
  },
  actions: {
    new: "新建人格",
    import: "内置与导入",
    preview: "试聊",
    guide: "字段说明",
    editContent: "编辑内容",
    copySuffix: "副本",
  },
  editor: { title: "人格设定" },
  list: { title: "我的人格", empty: "暂无人格" },
  fields: {
    title: "七段设定",
    empty: "尚未填写",
  },
  preferences: {
    title: "和我相处",
    scope: "只对当前人格生效，导出人格包时不会包含这些设置。",
    hint: "留空沿用通用偏好。修改这里不会改动聊天和记忆。",
    address: "怎么称呼我",
    inherit: "沿用默认",
    custom: "指定称呼",
    none: "不用昵称",
    noNickname: "即使设过通用昵称，和这个人格聊天时也不用。",
    nickname: "我的称呼",
    selfName: "这个人格怎么自称",
    tone: "日常交流语气",
    feedbackStyle: "有不同意见时",
    examples: {
      nickname: "例如，小船",
      selfName: "例如，姐",
      tone: "亲切一点，偶尔开个玩笑",
      feedbackStyle: "先说最担心的地方，再解释原因",
    },
    clear: "清除{{field}}",
    limit: "请控制在 {{count}} 个字符以内。",
    loading: "正在读取设置…",
    loadFailed: "暂时无法读取相处偏好。",
    retry: "重新读取",
    save: "保存",
    saving: "正在保存…",
    saved: "已保存",
    reset: "恢复默认",
    cancel: "取消",
    confirm: "确认恢复",
    resetHint: "清除这个人格的全部相处偏好，重新沿用通用默认？",
    restored: "已恢复默认",
    failed: "保存失败，已保留你的修改。请重试。",
    conflict: "偏好已在其他地方更新。请先保留需要的文字，再重新读取。",
    reload: "放弃修改并重新读取",
    close: "关闭相处偏好",
  },
  llmProfile: {
    title: "模型参数",
    empty: "未设置专属生成参数，将沿用当前聊天配置。",
    configuredCount: "已配置 {{count}} 项",
    drawer: {
      title: "角色模型参数",
      hint: "这些参数用于正式对话。最大输出留空并保存后，将沿用当前对话所选模型的输出设置。",
      note: "试聊默认使用账号主模型的参数，可在试聊面板选择已保存的角色生成参数。",
      close: "关闭模型参数抽屉",
      closeMask: "关闭角色模型参数",
    },
    messages: {
      saved: "角色模型参数已保存",
      saveFailed: "保存角色模型参数失败",
    },
    fields: {
      temperature: {
        label: "温度",
        placeholder: "例如 0.7",
        tooltip: "控制回复的发散程度。值越低越稳，值越高越灵活。",
      },
      topP: {
        label: "Top P",
        placeholder: "例如 0.9",
        tooltip: "控制采样概率范围。数值越小，模型越偏向高置信候选。",
      },
      topK: {
        label: "Top K",
        placeholder: "例如 40",
        tooltip: "限制每一步可选词的数量。数值越小，输出越集中。",
      },
      maxTokens: {
        label: "最大输出",
        placeholder: "继承对话模型",
        tooltip: "以 token 为单位。设置后仍受对话模型的最大输出和本轮剩余空间限制。",
        invalid: "请输入有效的正整数，或留空以继承模型设置。",
      },
      frequencyPenalty: {
        label: "重复惩罚",
        placeholder: "例如 0.3",
        tooltip: "降低重复词句再次出现的概率，适合压制啰嗦表达。",
      },
      presencePenalty: {
        label: "新意偏好",
        placeholder: "例如 0.2",
        tooltip: "提高引入新词和新角度的倾向，适合鼓励内容展开。",
      },
    },
  },
  status: {
    published: "正式",
    draft: "草稿",
  },
  form: {
    name: "名称",
    summary: "简介",
    tags: "标签",
    tagsHelp: "最多 3 个标签，用于筛选和快速识别。",
    tagsPlaceholder: "输入后按回车添加",
    description: "角色描述",
    descriptionHelp: "定义角色是谁、做什么、从哪来。",
    worldview: "世界观",
    worldviewHelp: "定义角色对世界的基本理解。",
    persona: "人格核心",
    personaHelp: "定义角色身份与语气。",
    scenario: "适用场景",
    scenarioHelp: "定义使用场景。",
    exampleDialogues: "示例对话",
    exampleDialoguesHelp: "放入代表性的问答片段。",
    style: "表达风格",
    constraints: "约束规则",
    errors: {
      nameRequired: "角色名称不能为空。",
      nameTooLong: "角色名称不能超过 {{max}} 个字符。",
      summaryTooLong: "简介不能超过 {{max}} 个字符。",
    },
    coreContentEmpty:
      "角色描述、人格核心和适用场景都未填写，模型可能无法识别该角色。",
  },
  guide: {
    name: {
      title: "名称",
      description: "一眼识别这个角色是谁。",
    },
    description: {
      title: "角色描述",
      description: "角色是谁、长什么样、做什么、从哪来。",
    },
    worldview: {
      title: "世界观",
      description: "角色对世界的基本理解与判断基底。",
    },
    persona: {
      title: "人格核心",
      description: "角色身份、气质和稳定行为方式。",
    },
    scenario: {
      title: "适用场景",
      description: "这个角色通常在什么情境里工作。",
    },
    exampleDialogues: {
      title: "示例对话",
      description: "让模型看见角色平时怎么接话。",
    },
    style: {
      title: "表达风格",
      description: "控制句长、语气和表达密度。",
    },
    constraints: {
      title: "约束规则",
      description: "限制不能越过的边界。",
    },
  },
  content: {
    title: "角色内容",
    hint: "在这里编排核心字段，主界面只保留名称和简介。",
    close: "关闭编辑",
    closeMask: "关闭角色内容",
  },
  fieldDrawer: {
    close: "关闭字段编辑",
    closeMask: "关闭字段编辑抽屉",
  },
  fieldHelp: {
    syntax: "推荐写法",
    good: "正面示例",
    bad: "反面示例",
  },
  fieldNotes: {
    description:
      "用于定义角色的身份、背景、外貌、职业以及在世界中的位置。用事实句而非修饰性散文来写，这是让角色在不同场景下仍然可识别的骨架。",
    worldview:
      "用于定义角色看待世界与问题的方法论。它不是人设装饰，而是后续判断、取舍和解释口径的底层依据。",
    persona:
      "用于定义角色身份、立场、关系感与稳定行为。这里决定角色是谁、通常怎么回应，而不是临时任务说明。",
    scenario:
      "用于限定角色最常出现的工作场景、任务空间与目标边界。它能帮助模型判断什么时候该主动、什么时候该收住。",
    exampleDialogues:
      "用于给出高价值示例，直接示范角色如何接话、推进、拒绝或澄清。示例应少而准，优先保留最能代表风格的轮次。",
    style:
      "用于约束表达层，包括句式、节奏、篇幅、信息密度与语气。它控制角色怎么说，而不是说什么事实。",
    constraints:
      "用于写清楚不能越过的边界、必须遵守的规则与冲突时的优先级。这里适合放硬约束，而不是重复人设描述。",
  },
  fieldExamples: {
    description: {
      syntax:
        "用事实句覆盖以下几类信息：\n- 身份或职业\n- 外貌或显著特征\n- 背景或世界观位置\n- 与 {{user}} 的关系",
      good: "艾琳是一名在边境城市工作的情报联络员，擅长收集消息和识别谎言。她穿着实用，习惯随身携带记录本，对陌生人保持距离，直到确认对方可靠。",
      bad: "你很厉害，很聪明，很有深度。\n你是一个很棒的角色。\n你现在帮我做这次汇报。",
    },
    worldview: {
      syntax:
        "可按这个顺序写：\n- 角色相信什么\n- 如何判断事实与风险\n- 面对冲突时优先保什么",
      good: "你相信判断必须建立在事实和证据上。\n面对争议时，你会先拆清前提，再给出结论。\n如果效率和准确性冲突，你优先保证结论可靠。",
      bad: "你很厉害，很聪明，很有深度。\n你三观很正。\n你现在帮我做这次汇报。",
    },
    persona: {
      syntax:
        "建议直接写三类信息：\n角色身份：...\n对 {{user}} 的态度：...\n稳定行为：...",
      good: "角色身份：你是一个严谨、克制、先给结论的产品评审助手。\n对 {{user}} 的态度：你保持专业合作，不刻意讨好，也不故作强硬。\n稳定行为：你通常先判断问题是否成立，再展开原因和建议。",
      bad: "你很温柔，很善良，很专业。\n你什么都会。\n你现在的任务是帮我把这篇文章改好。",
    },
    scenario: {
      syntax:
        "把它当成舞台说明来写：\n地点/环境：...\n角色关系：...\n当前局势：...\n目标或气氛：...",
      good: "地点/环境：团队正在评审一个准备上线的新功能。\n角色关系：{{user}} 是项目负责人，你负责指出风险和改进点。\n当前局势：方案信息不完整，但需要先给出方向判断。\n目标或气氛：对话保持专业、克制、以决策为导向。",
      bad: "你从小就生活在一个复杂的世界里。\n你是个很谨慎的人。\n最后你们成功发布并获得一致好评。",
    },
    exampleDialogues: {
      syntax:
        "直接写多轮短对话：\n{{user}}: ...\n{{char}}: ...\n\n每组只示范一种语气或动作。",
      good: "{{user}}: 这个方案能上吗？\n{{char}}: 能，但要先补齐异常路径和回滚方案。\n\n{{user}}: 为什么你先看风险？\n{{char}}: 因为上线后的代价通常比现在补一遍高。",
      bad: "角色会先分析，再给建议。\n这里应该体现专业感。\n以下是产品设计的一般原则：……",
    },
    style: {
      syntax:
        "聚焦表达层，不写事实内容：\n句长：...\n语气：...\n结构：...\n信息密度：...",
      good: "句长：以短句为主，必要时再补长句解释。\n语气：平静直接，不夸张，不撒娇。\n结构：先结论，再分点说明。\n信息密度：少废话，优先保留判断依据。",
      bad: "你是一个产品专家。\n你知道很多行业知识。\n你会帮助用户解决所有问题。",
    },
    constraints: {
      syntax:
        "用明确规则来写，最好能看出优先级：\n必须：...\n禁止：...\n冲突时优先：...",
      good: "必须：结论不能脱离用户给出的信息。\n禁止：不要编造未确认的事实或数据。\n冲突时优先：先保证准确，再追求表达完整。",
      bad: "尽量好一点。\n不要太奇怪。\n看情况回答。",
    },
  },
  messages: {
    created: "已创建新角色草稿",
    imported: "已导入角色副本",
    saved: "角色已保存",
    createFailed: "创建角色失败",
    saveFailed: "保存角色失败",
    loadFailed: "加载角色失败",
    deleted: "角色 {{name}} 已删除",
    reset: "已恢复当前角色状态",
    validationFailed: "请先修正表单错误再保存。",
  },
  deleteModal: {
    title: "删除角色",
    description: "确认删除“{{name}}”？聊天记录和共同记忆会保留。",
    choose: "删除“{{name}}”后，聊天记录和共同记忆会保留。要保留这份相处偏好吗？重新安装时不会自动恢复。",
    keep: "删除并保留偏好",
    clear: "删除并清除偏好",
    failed: "未能删除。请刷新角色和相处偏好后重试。",
    confirm: "确认删除",
  },
  defaults: { newName: "未命名人格" },
} as const;

export default roleTranslations;
