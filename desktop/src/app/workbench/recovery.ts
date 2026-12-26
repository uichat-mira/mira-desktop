// Device-local presentation checkpoints. Only providers that opt in can
// persist data; runtime objects, arbitrary payloads and leases never cross.
export type WorkbenchSavedTab = {
  id: string;
  definitionId: string;
  title: string;
  checkpoint: unknown;
};
export type WorkbenchSavedSession = {
  version: 1;
  tabs: WorkbenchSavedTab[];
  activeId: string | null;
  visible: boolean;
  width: number;
};

export interface WorkbenchRecoveryStore {
  read(sessionId: string): WorkbenchSavedSession | null;
  write(sessionId: string, value: WorkbenchSavedSession): void;
  remove(sessionId: string): void;
  removeDefinition(definitionId: string): void;
}

const MAX_RECORD_LENGTH = 256 * 1024;
const MAX_TABS = 200;
const validString = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

export function decodeWorkbenchSession(raw: string): WorkbenchSavedSession | null {
  if (raw.length > MAX_RECORD_LENGTH) return null;
  try {
    const v = JSON.parse(raw) as WorkbenchSavedSession;
    if (!v || v.version !== 1 || !Array.isArray(v.tabs) ||
        v.tabs.length > MAX_TABS || typeof v.visible !== "boolean" ||
        !Number.isFinite(v.width) || v.width <= 0 || v.width > 10000) return null;
    const ids = new Set<string>();
    for (const tab of v.tabs) {
      if (!tab || !validString(tab.id, 256) || !validString(tab.definitionId, 128) ||
          typeof tab.title !== "string" || tab.title.length > 1024 ||
          !Object.hasOwn(tab, "checkpoint") || ids.has(tab.id) ||
          Object.hasOwn(Object.prototype, tab.id) || tab.id === "prototype") return null;
      ids.add(tab.id);
    }
    if (v.activeId !== null && !ids.has(v.activeId)) return null;
    return v;
  } catch {
    return null;
  }
}

// UUID claim is only a renderer storage namespace, NOT native authorization.
// P4.1 validates the account separately in Main before issuing any lease.
export function localWorkbenchAccountKey(token: string): string | null {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    const id = payload.browserProfileId;
    return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function createLocalWorkbenchRecovery(
  storage: Storage,
  accountKey: string,
  isDurableSession: (id: string) => boolean,
  onError: (error: unknown) => void = (error) => console.error("[Workbench recovery]", error),
): WorkbenchRecoveryStore {
  const prefix = `mira.workbench.v1.${encodeURIComponent(accountKey)}.`;
  const key = (id: string) => prefix + encodeURIComponent(id);
  const readKey = (k: string) => {
    const raw = storage.getItem(k);
    if (raw === null) return null;
    const result = decodeWorkbenchSession(raw);
    if (!result) {
      storage.removeItem(k);
      onError(new Error("Invalid Workbench checkpoint"));
    }
    return result;
  };
  const writeKey = (k: string, value: WorkbenchSavedSession) => {
    const raw = JSON.stringify(value);
    if (!decodeWorkbenchSession(raw)) throw new Error("Workbench checkpoint exceeds schema or size limit");
    if (storage.getItem(k) !== raw) storage.setItem(k, raw);
  };
  return {
    read(id) {
      if (!isDurableSession(id)) return null;
      try { return readKey(key(id)); } catch (error) { onError(error); return null; }
    },
    write(id, value) {
      if (!isDurableSession(id)) return;
      try { writeKey(key(id), value); } catch (error) {
        // Never knowingly leave an older membership snapshot that could
        // resurrect a closed tab. Live state remains usable.
        try { storage.removeItem(key(id)); } catch (removeError) { onError(removeError); }
        onError(error);
      }
    },
    remove(id) {
      if (!isDurableSession(id)) return;
      try { storage.removeItem(key(id)); } catch (error) { onError(error); }
    },
    removeDefinition(definitionId) {
      // Include records never adopted in this process (e.g. profile clear).
      try {
        const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i))
          .filter((k): k is string => k !== null && k.startsWith(prefix));
        for (const k of keys) {
          const record = readKey(k);
          if (!record) continue;
          const tabs = record.tabs.filter((tab) => tab.definitionId !== definitionId);
          if (tabs.length === record.tabs.length) continue;
          try {
            writeKey(k, { ...record, tabs,
              activeId: tabs.some((tab) => tab.id === record.activeId) ? record.activeId : tabs.at(-1)?.id ?? null });
          } catch (error) {
            try { storage.removeItem(k); } catch (removeError) { onError(removeError); }
            onError(error);
          }
        }
      } catch (error) { onError(error); }
    },
  };
}
