import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AUTH_REQUIRED_EVENT,
  AuthRequiredEventDetail,
  clearSessionFromStorage,
  readSessionFromStorage,
  writeSessionToStorage,
} from "@/shared/lib/sessionStorage";
import { SessionState } from "@/shared/types/auth";
import { getCurrentUser } from "@/shared/api/auth";
import { revokeDesktopBrowserScope } from "@/shared/platform/desktopBrowser";
import { getCloudAccount } from "@/shared/platform/cloudAccount";
import { syncScheduleSession } from "@/shared/platform/desktopRuntime";

function publishLocalSession(token: string | null) {
  // IPC failures cannot change the local login. Never log the bearer or IPC arguments.
  void getCloudAccount()?.setLocalSession(token).catch(() => console.warn("[Mira ID] Session sync failed"));
  void syncScheduleSession(token).catch(() => console.warn("[Schedules] Session sync failed"));
}

type AuthContextValue = {
  session: SessionState | null;
  isCheckingSession: boolean;
  authErrorMessage: string;
  login: (session: SessionState) => void;
  logout: (message?: string) => void;
  consumeAuthError: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

type AuthProviderProps = {
  children: ReactNode;
};

/**
 * AuthProvider owns persisted login session state.
 *
 * It is intentionally the only provider that writes/clears auth session
 * storage. Other providers should react to `session?.token`, not duplicate
 * token persistence logic.
 */
export function AuthProvider({ children }: AuthProviderProps) {
  const [session, setSession] = useState<SessionState | null>(() =>
    readSessionFromStorage(),
  );
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [authErrorMessage, setAuthErrorMessage] = useState("");
  const sessionRevisionRef = useRef(0);
  const tokenRef = useRef(session?.token ?? null);

  const logout = useCallback((message = "") => {
    sessionRevisionRef.current += 1;
    tokenRef.current = null;
    publishLocalSession(null);
    void revokeDesktopBrowserScope().catch((error) => console.error("[Browser scope revoke]", error));
    clearSessionFromStorage();
    setSession(null);
    setAuthErrorMessage(message);
  }, []);

  const login = useCallback((nextSession: SessionState) => {
    sessionRevisionRef.current += 1;
    if (tokenRef.current !== nextSession.token) {
      if (tokenRef.current) publishLocalSession(null);
      void revokeDesktopBrowserScope().catch((error) => console.error("[Browser scope revoke]", error));
      tokenRef.current = nextSession.token;
    }
    writeSessionToStorage(nextSession);
    setSession(nextSession);
    setAuthErrorMessage("");
  }, []);

  const consumeAuthError = useCallback(() => {
    setAuthErrorMessage("");
  }, []);

  useEffect(() => {
    const handleAuthRequired = (event: Event) => {
      const detail = (event as CustomEvent<AuthRequiredEventDetail>).detail;
      logout(detail?.message || "登录状态已过期，请重新登录。");
    };

    globalThis.addEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired);
    return () => {
      globalThis.removeEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired);
    };
  }, [logout]);

  useEffect(() => {
    const validation = new AbortController();
    const currentToken = session?.token;
    const validationRevision = sessionRevisionRef.current;

    const validateCurrentSession = async () => {
      if (!currentToken) {
        if (validationRevision === 0) publishLocalSession(null);
        setIsCheckingSession(false);
        return;
      }

      try {
        const { user } = await getCurrentUser(validation.signal);

        if (!validation.signal.aborted && sessionRevisionRef.current === validationRevision) {
          login({
            token: currentToken,
            user,
          });
          publishLocalSession(currentToken);
        }
      } catch {
        if (!validation.signal.aborted && sessionRevisionRef.current === validationRevision) {
          logout("登录状态已过期，请重新登录。");
        }
      } finally {
        if (!validation.signal.aborted) {
          setIsCheckingSession(false);
        }
      }
    };

    void validateCurrentSession();

    // Cancel stale /me responses, including 401s from a previous login. Closing a
    // renderer does not log the user out of the background scheduler.
    return () => validation.abort();
  }, [login, logout, session?.token]);

  const value = useMemo(
    () => ({
      session,
      isCheckingSession,
      authErrorMessage,
      login,
      logout,
      consumeAuthError,
    }),
    [
      session,
      isCheckingSession,
      authErrorMessage,
      login,
      logout,
      consumeAuthError,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }

  return context;
}
