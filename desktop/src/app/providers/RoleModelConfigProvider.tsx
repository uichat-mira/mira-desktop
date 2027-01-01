import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getAgentLanguageModelBindings, listLanguageModelProviders } from "@/shared/api/languageModels";
import type { AgentLanguageModelBinding, LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import { useAuth } from "@/app/providers/AuthProvider";

type ModelConfig = {
  loading: boolean;
  loaded: boolean;
  errorMessage: string;
  languageProviders: LanguageModelProvider[];
  mainModel: { binding: AgentLanguageModelBinding; name: string; key: string } | null;
};

type RoleModelConfigContextValue = ModelConfig & {
  hasDefaultLlm: boolean;
  refresh: () => Promise<void>;
};

const emptyConfig: ModelConfig = {
  loading: false,
  loaded: false,
  errorMessage: "",
  languageProviders: [],
  mainModel: null,
};

const RoleModelConfigContext = createContext<RoleModelConfigContextValue | null>(null);
const ROLE_MODEL_CONFIG_CHANGED_EVENT = "role-model-config-changed";

async function readConfig(signal: AbortSignal): Promise<ModelConfig> {
  const [bindings, languageProviders] = await Promise.all([
    getAgentLanguageModelBindings(signal),
    listLanguageModelProviders(signal),
  ]);
  const binding = bindings.main;
  const provider = binding && languageProviders.find(p => p.id === binding.providerId);
  const entry = provider?.models.find(m => m.id === binding?.modelId);
  const mainModel = binding && provider && entry ? {
    binding,
    name: entry.name,
    key: JSON.stringify([binding, provider.protocol, provider.endpoint]),
  } : null;
  return { ...emptyConfig, loaded: true, languageProviders, mainModel };
}

type PendingRead = { controller: AbortController; promise: Promise<void> };

export function RoleModelConfigProvider({ children }: { children: ReactNode }) {
  const { session, isCheckingSession } = useAuth();
  // Wait for RequireAuth's session check so the route and provider share one read.
  const token = isCheckingSession ? undefined : session?.token;
  // A new login gets its own identity even if a previous token is reused.
  // Filter the snapshot during render, before children can see another user's data.
  const owner = useMemo(() => token ? Symbol("model config") : null, [token]);
  const [snapshot, setSnapshot] = useState<{ owner: symbol; config: ModelConfig } | null>(null);
  const config = snapshot && snapshot.owner === owner ? snapshot.config : emptyConfig;
  const pending = useRef<PendingRead | null>(null);
  const activeOwner = useRef<symbol | null>(null);

  const cancelPending = useCallback(() => {
    pending.current?.controller.abort();
    pending.current = null;
  }, []);

  useLayoutEffect(() => {
    activeOwner.current = owner;
    if (!owner) setSnapshot(null);
    return () => {
      activeOwner.current = null;
      cancelPending();
    };
  }, [owner, cancelPending]);

  const refresh = useCallback((): Promise<void> => {
    if (!owner || activeOwner.current !== owner) return Promise.resolve();
    if (pending.current) return pending.current.promise;

    const controller = new AbortController();
    setSnapshot(previous => ({
      owner,
      config: { ...(previous?.owner === owner ? previous.config : emptyConfig), loading: true },
    }));

    const promise = readConfig(controller.signal).then(
      next => {
        if (!controller.signal.aborted) setSnapshot({ owner, config: next });
      },
      error => {
        if (controller.signal.aborted) return;
        // Stop the sibling GET if only one of the two reads failed.
        controller.abort();
        setSnapshot({
          owner,
          config: {
            ...emptyConfig,
            loaded: true,
            errorMessage: error instanceof Error ? error.message : "加载模型配置失败",
          },
        });
      },
    ).finally(() => {
      if (pending.current?.controller === controller) pending.current = null;
    });
    pending.current = { controller, promise };
    return promise;
  }, [owner]);

  useEffect(() => {
    if (!owner) return;
    void refresh();

    // A successful settings write invalidates any read begun before the save.
    // Normal route and session refreshes share the current request instead.
    const handleConfigChanged = () => {
      cancelPending();
      void refresh();
    };
    window.addEventListener(ROLE_MODEL_CONFIG_CHANGED_EVENT, handleConfigChanged);
    return () => window.removeEventListener(ROLE_MODEL_CONFIG_CHANGED_EVENT, handleConfigChanged);
  }, [owner, refresh, cancelPending]);

  const value = useMemo<RoleModelConfigContextValue>(() => ({
    ...config,
    hasDefaultLlm: Boolean(config.mainModel),
    refresh,
  }), [config, refresh]);

  return (
    <RoleModelConfigContext.Provider value={value}>
      {children}
    </RoleModelConfigContext.Provider>
  );
}

export function useRoleModelConfigs() {
  const context = useContext(RoleModelConfigContext);

  if (!context) {
    throw new Error(
      "useRoleModelConfigs must be used within RoleModelConfigProvider",
    );
  }

  return context;
}

export function broadcastRoleModelConfigChanged() {
  window.dispatchEvent(new Event(ROLE_MODEL_CONFIG_CHANGED_EVENT));
}
