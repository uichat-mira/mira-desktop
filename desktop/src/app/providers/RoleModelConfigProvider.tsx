import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getAgentLanguageModelBindings, listLanguageModelProviders } from "@/shared/api/languageModels";
import type { AgentLanguageModelBinding, LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import { useAuth } from "@/app/providers/AuthProvider";
type RoleModelConfigContextValue = {
  loading: boolean;
  loaded: boolean;
  errorMessage: string;
  hasDefaultLlm: boolean;
  languageProviders: LanguageModelProvider[];
  mainModel: {binding:AgentLanguageModelBinding;name:string;key:string}|null;
  refresh: () => Promise<void>;
};

const RoleModelConfigContext =
  createContext<RoleModelConfigContextValue | null>(null);

const ROLE_MODEL_CONFIG_CHANGED_EVENT = "role-model-config-changed";

export function RoleModelConfigProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { session } = useAuth();
  const [languageProviders, setLanguageProviders] = useState<LanguageModelProvider[]>([]);
  const [mainModel,setMainModel]=useState<RoleModelConfigContextValue["mainModel"]>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!session?.token) {
      setLanguageProviders([]);
      setMainModel(null);
      setLoading(false);
      setLoaded(false);
      setErrorMessage("");
      return;
    }

    setLoading(true);

    try {
      const [bindings, providers] = await Promise.all([getAgentLanguageModelBindings(),listLanguageModelProviders()]);
      setLanguageProviders(providers);
      const selected=bindings.main;
      const provider=selected?providers.find(p=>p.id===selected.providerId):undefined;
      const entry=provider?.models.find(m=>m.id===selected?.modelId);
      setMainModel(selected&&provider&&entry?{binding:selected,name:entry.name,key:JSON.stringify([selected,provider.protocol,provider.endpoint])}:null);
      setLoaded(true);
      setErrorMessage("");
    } catch (error) {
      setLanguageProviders([]);
      setMainModel(null);
      setLoaded(true);
      setErrorMessage(
        error instanceof Error ? error.message : "加载模型配置失败",
      );
    } finally {
      setLoading(false);
    }
  }, [session?.token]);

  useEffect(() => {
    if (!session?.token) {
      setLanguageProviders([]);
      setMainModel(null);
      setLoading(false);
      setLoaded(false);
      setErrorMessage("");
      return;
    }

    void refresh();
  }, [refresh, session?.token]);

  useEffect(() => {
    const handleConfigChanged = () => {
      if (!session?.token) {
        return;
      }

      void refresh();
    };

    window.addEventListener(
      ROLE_MODEL_CONFIG_CHANGED_EVENT,
      handleConfigChanged,
    );

    return () => {
      window.removeEventListener(
        ROLE_MODEL_CONFIG_CHANGED_EVENT,
        handleConfigChanged,
      );
    };
  }, [refresh, session?.token]);

  const value = useMemo<RoleModelConfigContextValue>(
    () => ({
      loading,
      loaded,
      errorMessage,
      hasDefaultLlm: Boolean(mainModel),
      languageProviders,
      mainModel,
      refresh,
    }),
    [
      loading,
      loaded,
      errorMessage,
      languageProviders,
      mainModel,
      refresh,
    ],
  );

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
