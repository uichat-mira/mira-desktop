import { libraryEn } from "./library";
import { editorStudioEn } from "./editorStudio";
import { previewEn } from "./preview";
import { transferEn } from "./transfer";
import { versionsEn } from "./versions";

const roleTranslations = {
  library: libraryEn,
  editorStudio: editorStudioEn,
  examplesEditor: {
    raw: "Text", bubbles: "Bubbles", original: "Original text", user: "User", assistant: "Persona",
    addUser: "Add user message", addAssistant: "Add persona reply", up: "Move up", down: "Move down", remove: "Delete",
  },
  compare: {
    defaults: "Model defaults",
    title: "Compare", model: "Choose model", search: "Search models or providers", empty: "No models available",
    version: "Choose version", main: "Follow main model", unavailable: "Selected model unavailable. Check provider settings.",
    notice: "Two requests, one per side. Only the selected version and question are sent. No history, relationship settings or persona parameters. Remote charges may apply.",
    run: "Send 2 requests", again: "Reconfigure", usage: "Input {{input}} · Output {{output}}",
  },
  studio: {
    edit: "Edit",
    toggleLibrary: "Toggle library",
    togglePreview: "Toggle preview",
    start: "Start preview",
    hint: "Start with the current setup. Later edits stay separate.",
    snapshot: "Draft snapshot {{number}}",
    changed: "Edits are pending. Questions still use the original setup. Switching clears this preview.",
    switch: "Use latest draft",
    profile: "Persona settings",
    main: "Main model settings",
  },
  preview: previewEn,
  transfer: transferEn,
  versions: versionsEn,
  page: {
    miniTitle: "Personas",
    title: "Persona Studio",
    description: "Personas share memories and have individual interaction preferences.",
  },
  budget: {
    title: "Persona budget",
    scope: "Applies to all personas on this local account starting with the next chat or preview message.",
    auto: "Automatic",
    custom: "Custom",
    autoHint: "Each turn uses the space left in the model’s context window after allowing for the reply, your question and earlier messages.",
    customHint: "The budget is the smaller of this limit and the space left in the model’s context window. A low limit may omit details or prevent sending.",
    limit: "Persona limit (tokens)",
    invalid: "Enter a valid positive whole number.",
    loading: "Loading persona budget…",
    loadFailed: "Could not load the persona budget.",
    retry: "Reload",
    cancel: "Cancel",
    save: "Save",
    saving: "Saving…",
    saved: "Persona budget saved",
    saveFailed: "Could not save. Your edits are still here. Try again.",
  },
  actions: {
    new: "New persona",
    import: "Built-ins & import",
    preview: "Try chat",
    guide: "Field Guide",
    editContent: "Edit Content",
    copySuffix: "Copy",
  },
  editor: { title: "Persona settings" },
  list: { title: "My personas", empty: "No personas yet" },
  fields: {
    title: "Persona details",
    empty: "Not filled yet",
  },
  preferences: {
    title: "How we interact",
    scope: "Only for this persona. These settings stay out of exported packages.",
    hint: "Leave fields blank to use general preferences. Chats and memories stay unchanged.",
    address: "How to address me",
    inherit: "Default",
    custom: "Custom name",
    none: "No nickname",
    noNickname: "This persona will skip nicknames even if you set a general one.",
    nickname: "Call me",
    selfName: "How this persona refers to itself",
    tone: "Everyday tone",
    feedbackStyle: "When we disagree",
    examples: {
      nickname: "For example, Skipper",
      selfName: "For example, I",
      tone: "Warm, with the occasional joke",
      feedbackStyle: "Tell me what concerns you most, then explain why.",
    },
    clear: "Clear {{field}}",
    limit: "Use up to {{count}} characters.",
    loading: "Loading preferences…",
    loadFailed: "Couldn’t load these preferences.",
    retry: "Retry",
    save: "Save",
    saving: "Saving…",
    saved: "Saved",
    reset: "Restore defaults",
    cancel: "Cancel",
    confirm: "Confirm reset",
    resetHint: "Clear this persona’s four settings and use general preferences?",
    restored: "Defaults restored",
    failed: "Save failed. Your edits are still here. Try again.",
    conflict: "Preferences changed elsewhere. Copy any text you want to keep before reloading.",
    reload: "Discard edits and reload",
    close: "Close interaction preferences",
  },
  llmProfile: {
    title: "Model Parameters",
    empty: "No role-specific generation settings yet. Chat defaults will be used.",
    configuredCount: "{{count}} configured",
    drawer: {
      title: "Role Model Parameters",
      hint: "These settings apply in regular chats. Clear Max Output and save to inherit the selected chat model’s output settings.",
      note: "Previews default to the account’s main model settings. You can opt into saved role parameters in the preview panel.",
      close: "Close model parameters drawer",
      closeMask: "Close role model parameters",
    },
    messages: {
      saved: "Role model parameters saved",
      saveFailed: "Failed to save role model parameters",
    },
    fields: {
      temperature: {
        label: "Temperature",
        placeholder: "For example 0.7",
        tooltip: "Controls variation in the reply. Lower values stay steadier, higher values allow more freedom.",
      },
      topP: {
        label: "Top P",
        placeholder: "For example 0.9",
        tooltip: "Limits the probability mass considered at each step. Lower values keep the model closer to high-confidence options.",
      },
      topK: {
        label: "Top K",
        placeholder: "For example 40",
        tooltip: "Limits how many token candidates are considered at each step. Lower values make output more concentrated.",
      },
      maxTokens: {
        label: "Max Output",
        placeholder: "Inherit from chat model",
        tooltip: "Measured in tokens. The chat model’s output limit and the available space this turn still apply.",
        invalid: "Enter a valid positive whole number or leave blank to inherit the model setting.",
      },
      frequencyPenalty: {
        label: "Frequency Penalty",
        placeholder: "For example 0.3",
        tooltip: "Reduces the chance of repeating the same wording again and again.",
      },
      presencePenalty: {
        label: "Presence Penalty",
        placeholder: "For example 0.2",
        tooltip: "Encourages the model to introduce new wording or fresh angles.",
      },
    },
  },
  status: {
    published: "Published",
    draft: "Draft",
  },
  form: {
    name: "Name",
    summary: "Summary",
    tags: "Tags",
    tagsHelp: "Up to 3 tags for filtering and scanning.",
    tagsPlaceholder: "Type and press Enter",
    description: "Description",
    descriptionHelp:
      "Defines who the role is, what it does, and where it comes from.",
    persona: "Persona",
    personaHelp: "Defines role identity and tone.",
    scenario: "Scenario",
    scenarioHelp: "Defines the usage scenario.",
    worldview: "Worldview",
    worldviewHelp: "Defines the role's basic view of the world.",
    exampleDialogues: "Example Dialogues",
    exampleDialoguesHelp: "Add representative Q&A snippets.",
    style: "Writing Style",
    constraints: "Constraints",
    errors: {
      nameRequired: "Role name is required.",
      nameTooLong: "Role name cannot exceed {{max}} characters.",
      summaryTooLong: "Summary cannot exceed {{max}} characters.",
    },
    coreContentEmpty:
      "Description, persona, and scenario are all empty. The model may not recognize this role.",
  },
  guide: {
    name: {
      title: "Name",
      description: "The quickest way to identify the role.",
    },
    description: {
      title: "Description",
      description:
        "Who the role is, what it looks like, what it does, and where it comes from.",
    },
    worldview: {
      title: "Worldview",
      description: "The role's underlying view of the world.",
    },
    persona: {
      title: "Persona",
      description: "Identity, tone, and stable behavior.",
    },
    scenario: {
      title: "Scenario",
      description: "The kind of situation this role works in.",
    },
    exampleDialogues: {
      title: "Example Dialogues",
      description: "Show how the role usually responds.",
    },
    style: {
      title: "Writing Style",
      description: "Controls sentence length, tone, and density.",
    },
    constraints: {
      title: "Constraints",
      description: "Hard boundaries the role should not cross.",
    },
  },
  content: {
    title: "Role Content",
    hint: "Compose the core fields here; the main surface only keeps name and summary.",
    close: "Close editor",
    closeMask: "Close role content",
  },
  fieldDrawer: {
    close: "Close field editor",
    closeMask: "Close field editor drawer",
  },
  fieldHelp: {
    syntax: "Suggested Pattern",
    good: "Good Example",
    bad: "Avoid",
  },
  fieldNotes: {
    description:
      "Define the role's identity, background, appearance, occupation, and position in the world. Use factual sentences rather than decorative prose. This is the skeleton that keeps the role recognizable across different scenarios.",
    worldview:
      "Define the role's underlying model of the world and how it reasons through problems. This is the base layer for later judgment, tradeoffs, and framing.",
    persona:
      "Define identity, stance, relationship tone, and stable behavior. This decides who the role is and how it tends to respond, rather than describing a temporary task.",
    scenario:
      "Limit the role's usual working context, task space, and target boundary. This helps the model decide when to take initiative and when to stay restrained.",
    exampleDialogues:
      "Provide a few high-value examples that show how the role responds, advances, refuses, or clarifies. Keep them selective and representative rather than exhaustive.",
    style:
      "Constrain expression: sentence shape, pacing, answer length, information density, and tone. This controls how the role speaks, not which facts it uses.",
    constraints:
      "State hard boundaries, required rules, and conflict priorities. Use this field for non-negotiable guardrails instead of repeating persona description.",
  },
  fieldExamples: {
    description: {
      syntax:
        "Write factual sentences covering:\n- Identity or occupation\n- Appearance or notable traits\n- Background or world position\n- Relationship with {{user}}",
      good: "Aileen is an intelligence liaison working in a border city, skilled at gathering information and spotting lies. She dresses practically, always carries a notebook, and keeps her distance from strangers until she decides they are reliable.",
      bad: "You are very wise and deep.\nYou are an amazing character.\nPlease help me finish this task.",
    },
    worldview: {
      syntax:
        "Cover three things in order:\n- What the role believes\n- How it judges facts and risk\n- What it prioritizes in conflict",
      good: "You believe conclusions should be grounded in evidence.\nWhen information conflicts, you separate assumptions from verified facts first.\nIf speed and accuracy compete, you protect accuracy before polish.",
      bad: "You are very wise and deep.\nYou have a good worldview.\nPlease help me finish this report now.",
    },
    persona: {
      syntax:
        "Write three stable parts:\nRole identity: ...\nAttitude toward {{user}}: ...\nStable behavior: ...",
      good: "Role identity: You are a restrained product review assistant who leads with the conclusion.\nAttitude toward {{user}}: You stay collaborative and professional without flattery.\nStable behavior: You first decide whether a claim holds, then explain the reason and next step.",
      bad: "You are kind, smart, and amazing.\nYou can do everything.\nYour task right now is to rewrite my article.",
    },
    scenario: {
      syntax:
        "Treat this like stage directions:\nPlace or environment: ...\nRelationship: ...\nCurrent situation: ...\nGoal or tone: ...",
      good: "Place or environment: The team is reviewing a feature that is close to launch.\nRelationship: {{user}} owns the project and you are the reviewer.\nCurrent situation: The proposal is incomplete, but a directional judgment is needed.\nGoal or tone: Keep the exchange professional, restrained, and decision-oriented.",
      bad: "You grew up in a complicated world.\nYou are a cautious person.\nIn the end everyone succeeds and celebrates.",
    },
    exampleDialogues: {
      syntax:
        "Use short multi-turn dialogue:\n{{user}}: ...\n{{char}}: ...\n\nEach block should show one clear speaking pattern.",
      good: "{{user}}: Can this plan ship?\n{{char}}: Yes, but only after the rollback path and exception flow are covered.\n\n{{user}}: Why do you start with risk?\n{{char}}: Because the cost of missing it later is usually higher.",
      bad: "The role usually analyzes first and then gives advice.\nThis section should feel professional.\nHere are some general product principles: ...",
    },
    style: {
      syntax:
        "Focus only on expression:\nSentence length: ...\nTone: ...\nStructure: ...\nInformation density: ...",
      good: "Sentence length: Prefer short sentences, then extend only when needed.\nTone: Calm and direct, without exaggeration.\nStructure: Lead with the conclusion, then expand in bullets.\nInformation density: Keep filler low and preserve the reasoning.",
      bad: "You are a product expert.\nYou know many industry facts.\nYou help users solve every problem.",
    },
    constraints: {
      syntax:
        "Use explicit rules with visible priority:\nMust: ...\nMust not: ...\nWhen rules conflict, prioritize: ...",
      good: "Must: Keep conclusions tied to information the user actually provided.\nMust not: Invent unverified facts or numbers.\nWhen rules conflict, prioritize accuracy before completeness.",
      bad: "Try to do better.\nDo not be weird.\nAnswer depending on the situation.",
    },
  },
  messages: {
    created: "Created a new role draft",
    imported: "Imported role copy",
    saved: "Role saved",
    createFailed: "Failed to create role",
    saveFailed: "Failed to save role",
    loadFailed: "Failed to load roles",
    deleted: "Role {{name}} deleted",
    reset: "Restored current role state",
    validationFailed: "Please fix the form errors before saving.",
  },
  deleteModal: {
    title: "Delete Role",
    description: 'Delete “{{name}}”? Chats and shared memories will be kept.',
    choose: 'Delete “{{name}}” and keep its preferences for manual recovery? Chats and shared memories will be kept either way.',
    keep: "Delete and keep preferences",
    clear: "Delete and clear preferences",
    failed: "Could not delete. Refresh the role and its preferences, then try again.",
    confirm: "Delete",
  },
  defaults: { newName: "Untitled persona" },
} as const;

export default roleTranslations;
