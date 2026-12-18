import { asc, eq } from "drizzle-orm";
import { getDb, getSqlite } from "../index";
import { microApps } from "../schema";

export type MicroAppType =
  | "knowledge_query"
  | "tts"
  | "evolving_knowledge";

export type MicroAppSupportedAccessPoint =
  | "wecom.smart_robot"
  | "desktop.tts_studio"
  | "desktop.evolving_knowledge_studio";

export type MicroAppBindingFieldType =
  | "knowledge_base_select"
  | "text"
  | "textarea"
  | "number"
  | "switch"
  | "select";

export type MicroAppBindingFieldOption = {
  label: string;
  value: string;
};

export type MicroAppBindingFieldSchema = {
  key: string;
  label: string;
  type: MicroAppBindingFieldType;
  required: boolean;
  description?: string;
  placeholder?: string;
  defaultValue?: string | number | boolean | null;
  options?: MicroAppBindingFieldOption[];
};

export type MicroAppBindingSchema = {
  fields: MicroAppBindingFieldSchema[];
};

export type MicroAppRecord = {
  id: string;
  type: MicroAppType;
  name: string;
  description: string;
  supportedAccessPoints: MicroAppSupportedAccessPoint[];
  bindingSchema: MicroAppBindingSchema;
  runtimeKey: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

type MicroAppInput = Partial<Omit<MicroAppRecord, "id" | "createdAt" | "updatedAt">>;

const normalizeText = (value: string) => value.trim();

const parseJson = <T>(value: string, fallback: T): T => {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

export const ttsBindingSchema: MicroAppBindingSchema = {
  fields: [
    {
      key: "defaultProviderId",
      label: "默认 Provider",
      type: "select",
      required: true,
      description: "工作台初始使用的语音合成 provider。",
      defaultValue: "windows_builtin",
      options: [
        { label: "Windows Built-in Voice", value: "windows_builtin" },
        { label: "Piper Local", value: "piper_local" },
        { label: "GPT-SoVITS", value: "gpt_sovits" },
      ],
    },
  ],
};

const defaultDefinitionSeeds: Array<
  Omit<MicroAppRecord, "id" | "createdAt" | "updatedAt">
> = [
  {
    type: "tts",
    name: "TTS",
    description:
      "为桌面内的语音合成工作台保留共享注册定义和稳定 runtime key，不在这里承接实际语音合成逻辑。",
    supportedAccessPoints: ["desktop.tts_studio"],
    bindingSchema: ttsBindingSchema,
    runtimeKey: "tts",
    enabled: true,
  },
  {
    type: "evolving_knowledge",
    name: "智识进化库",
    description:
      "多媒体知识捕获与 AI 自我整理系统。捕获网页、图片、音频、视频，AI 自动重写、标签、发现概念关联与跨时间洞见。",
    supportedAccessPoints: ["desktop.evolving_knowledge_studio"],
    bindingSchema: { fields: [] },
    runtimeKey: "evolving_knowledge",
    enabled: true,
  },
];

const ensureTable = () => {
  const sqlite = getSqlite();
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS micro_app_definitions (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      type TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      supported_access_points_json TEXT NOT NULL DEFAULT '[]',
      binding_schema_json TEXT NOT NULL DEFAULT '{"fields":[]}',
      runtime_key TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_micro_apps_type
    ON micro_app_definitions(type)
  `);
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_micro_apps_enabled
    ON micro_app_definitions(enabled)
  `);
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_micro_apps_type_unique
    ON micro_app_definitions(type)
  `);
};

const seedDefaults = () => {
  const existingTypes = new Set(
    getDb()
      .select({ type: microApps.type })
      .from(microApps)
      .all()
      .map((row) => row.type),
  );

  for (const definition of defaultDefinitionSeeds) {
    if (existingTypes.has(definition.type)) {
      continue;
    }

    getDb()
      .insert(microApps)
      .values({
        type: definition.type,
        name: definition.name,
        description: definition.description,
        supportedAccessPointsJson: JSON.stringify(definition.supportedAccessPoints),
        bindingSchemaJson: JSON.stringify(definition.bindingSchema),
        runtimeKey: definition.runtimeKey,
        enabled: definition.enabled,
      })
      .run();
  }
};

const hasNonEmptyText = (value: string | null | undefined) =>
  typeof value === "string" && value.trim().length > 0;

const shouldBackfillAccessPoints = (
  accessPoints: MicroAppSupportedAccessPoint[],
  seed: Omit<MicroAppRecord, "id" | "createdAt" | "updatedAt">,
) => accessPoints.length === 0 && seed.supportedAccessPoints.length > 0;

const shouldBackfillBindingSchema = (
  schema: MicroAppBindingSchema,
  seed: Omit<MicroAppRecord, "id" | "createdAt" | "updatedAt">,
) => schema.fields.length === 0 && seed.bindingSchema.fields.length > 0;

const reconcileSeededDefinitions = () => {
  const seededByType = new Map(
    defaultDefinitionSeeds.map((definition) => [definition.type, definition]),
  );
  const existingRows = getDb().select().from(microApps).all();

  for (const row of existingRows) {
    const seed = seededByType.get(row.type as MicroAppType);
    if (!seed) {
      continue;
    }

    const parsedAccessPoints = parseJson<MicroAppSupportedAccessPoint[]>(
      row.supportedAccessPointsJson ?? "[]",
      [],
    );
    const parsedBindingSchema = parseJson<MicroAppBindingSchema>(
      row.bindingSchemaJson ?? "{\"fields\":[]}",
      { fields: [] },
    );

    const nextDescription = hasNonEmptyText(row.description)
      ? row.description
      : seed.description;
    const nextAccessPoints = shouldBackfillAccessPoints(parsedAccessPoints, seed)
      ? seed.supportedAccessPoints
      : parsedAccessPoints;
    const nextBindingSchema = shouldBackfillBindingSchema(parsedBindingSchema, seed)
      ? seed.bindingSchema
      : parsedBindingSchema;
    const nextRuntimeKey = hasNonEmptyText(row.runtimeKey)
      ? row.runtimeKey
      : seed.runtimeKey;

    const changed =
      nextDescription !== row.description ||
      JSON.stringify(nextAccessPoints) !== row.supportedAccessPointsJson ||
      JSON.stringify(nextBindingSchema) !== row.bindingSchemaJson ||
      nextRuntimeKey !== row.runtimeKey;

    if (!changed) {
      continue;
    }

    getDb()
      .update(microApps)
      .set({
        description: nextDescription,
        supportedAccessPointsJson: JSON.stringify(nextAccessPoints),
        bindingSchemaJson: JSON.stringify(nextBindingSchema),
        runtimeKey: nextRuntimeKey,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(microApps.id, row.id))
      .run();
  }
};

const supportedTypes = new Set<string>(defaultDefinitionSeeds.map((definition) => definition.type));

const toRecord = (row: typeof microApps.$inferSelect): MicroAppRecord => ({
  id: row.id,
  type: row.type as MicroAppType,
  name: normalizeText(row.name),
  description: normalizeText(row.description),
  supportedAccessPoints: parseJson<MicroAppSupportedAccessPoint[]>(
    row.supportedAccessPointsJson ?? "[]",
    [],
  ),
  bindingSchema: parseJson<MicroAppBindingSchema>(
    row.bindingSchemaJson ?? "{\"fields\":[]}",
    { fields: [] },
  ),
  runtimeKey: normalizeText(row.runtimeKey),
  enabled: Boolean(row.enabled),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const microAppsRepository = {
  initialize() {
    ensureTable();
    seedDefaults();
    reconcileSeededDefinitions();
  },

  list(type?: MicroAppType) {
    const rows = type
      ? getDb()
          .select()
          .from(microApps)
          .where(eq(microApps.type, type))
          .orderBy(asc(microApps.createdAt))
          .all()
      : getDb()
          .select()
          .from(microApps)
          .orderBy(asc(microApps.type), asc(microApps.createdAt))
          .all();

    return rows.filter((row) => supportedTypes.has(row.type)).map(toRecord);
  },

  getById(id: string) {
    const row = getDb()
      .select()
      .from(microApps)
      .where(eq(microApps.id, id))
      .get();
    return row && supportedTypes.has(row.type) ? toRecord(row) : null;
  },

  getByType(type: MicroAppType) {
    const row = getDb()
      .select()
      .from(microApps)
      .where(eq(microApps.type, type))
      .get();
    return row && supportedTypes.has(row.type) ? toRecord(row) : null;
  },

  update(id: string, input: MicroAppInput) {
    const current = this.getById(id);
    if (!current) {
      return null;
    }

    const row = getDb()
      .update(microApps)
      .set({
        name: typeof input.name === "string" ? normalizeText(input.name) : current.name,
        description:
          typeof input.description === "string"
            ? normalizeText(input.description)
            : current.description,
        supportedAccessPointsJson: JSON.stringify(
          Array.isArray(input.supportedAccessPoints)
            ? input.supportedAccessPoints
            : current.supportedAccessPoints,
        ),
        bindingSchemaJson: JSON.stringify(input.bindingSchema ?? current.bindingSchema),
        runtimeKey:
          typeof input.runtimeKey === "string"
            ? normalizeText(input.runtimeKey)
            : current.runtimeKey,
        enabled: typeof input.enabled === "boolean" ? input.enabled : current.enabled,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(microApps.id, id))
      .returning()
      .get();

    return toRecord(row);
  },
};
