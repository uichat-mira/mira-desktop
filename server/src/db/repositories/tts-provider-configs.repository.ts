import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, getSqlite } from "../index";
import { ttsProviderConfigs } from "../schema";


export const ttsProviderIds = ["windows_builtin", "macos_builtin", "piper_local", "api_provider"] as const;
export type TtsProviderId = (typeof ttsProviderIds)[number];

export type TtsProviderConfigRecord = {
  id: string;
  providerId: TtsProviderId;
  displayName: string;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

const defaultSeeds: Array<{
  providerId: TtsProviderId;
  displayName: string;
  enabled: boolean;
  config: Record<string, unknown>;
}> = [
  {
    providerId: "macos_builtin",
    displayName: "macOS",
    enabled: true,
    config: { defaultVoice: "", rate: 0 },
  },
  {
    providerId: "windows_builtin",
    displayName: "Windows Built-in Voice",
    enabled: true,
    config: {
      defaultVoice: "",
      rate: 0,
      volume: 100,
    },
  },
  {
    providerId: "piper_local",
    displayName: "Piper Local",
    enabled: true,
    config: {
      modelPath: "",
      speaker: "",
    },
  },
  {
    providerId: "api_provider",
    displayName: "API 服务商",
    enabled: true,
    config: {
      voice: "alloy",
      responseFormat: "mp3",
      speed: 1,
    },
  },
];

const parseJson = (value: string, fallback: Record<string, unknown>) => {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return fallback;
  }
};

const ensureTable = () => {
  const sqlite = getSqlite();
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tts_provider_configs (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      provider_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tts_provider_configs_provider_id
    ON tts_provider_configs(provider_id)
  `);
};

const toRecord = (
  row: typeof ttsProviderConfigs.$inferSelect,
): TtsProviderConfigRecord => ({
  id: row.id,
  providerId: row.providerId as TtsProviderId,
  displayName: row.displayName.trim(),
  enabled: Boolean(row.enabled),
  config: parseJson(row.configJson ?? "{}", {}),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const seedDefaults = () => {
  const existing = new Set(
    getDb()
      .select({ providerId: ttsProviderConfigs.providerId })
      .from(ttsProviderConfigs)
      .all()
      .map((item) => item.providerId),
  );

  for (const seed of defaultSeeds) {
    if (existing.has(seed.providerId)) {
      continue;
    }

    getDb()
      .insert(ttsProviderConfigs)
      .values({
        providerId: seed.providerId,
        displayName: seed.displayName,
        enabled: seed.enabled,
        configJson: JSON.stringify(seed.config),
      })
      .run();
  }
};

export const ttsProviderConfigsRepository = {
  initialize() {
    ensureTable();
    seedDefaults();
    // Older workbench databases could mark bundled engines disabled.
    getDb().update(ttsProviderConfigs)
      .set({ enabled: true, updatedAt: new Date().toISOString() })
      .where(and(
        inArray(ttsProviderConfigs.providerId, ["windows_builtin", "piper_local"]),
        eq(ttsProviderConfigs.enabled, false),
      )).run();
  },

  list() {
    return getDb()
      .select()
      .from(ttsProviderConfigs)
      .where(inArray(ttsProviderConfigs.providerId, ttsProviderIds))
      .orderBy(asc(ttsProviderConfigs.providerId))
      .all()
      .map(toRecord);
  },

  getByProviderId(providerId: TtsProviderId) {
    if (!ttsProviderIds.includes(providerId)) return null;
    const row = getDb()
      .select()
      .from(ttsProviderConfigs)
      .where(eq(ttsProviderConfigs.providerId, providerId))
      .get();
    return row ? toRecord(row) : null;
  },

  saveConfig(providerId: TtsProviderId, config: Record<string, unknown>) {
    if (!ttsProviderIds.includes(providerId)) throw new Error("Unsupported TTS provider");
    const result = getDb().update(ttsProviderConfigs)
      .set({ enabled: true, configJson: JSON.stringify(config), updatedAt: new Date().toISOString() })
      .where(eq(ttsProviderConfigs.providerId, providerId))
      .run();
    if (!result.changes) throw new Error("Missing TTS provider configuration");
  },
};
