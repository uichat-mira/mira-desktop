import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/app/providers/AuthProvider";
import { getMiraId, type MiraIdApi, type MiraIdView } from "@/shared/platform/miraId";

export function useMiraId() {
  const { session, isCheckingSession } = useAuth();
  const token = !isCheckingSession ? session?.token : undefined;
  const api = getMiraId();
  const [state, setState] = useState<{ token: string; view: MiraIdView }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const sequence = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setError("");
    setBusy(false);
    setState(undefined);
    if (!token || !api) return;
    const refresh = async () => {
      const id = ++sequence.current;
      try {
        const view = await api.status(token);
        if (generation.current === current && sequence.current === id) {
          setState({ token, view });
          setError("");
        }
      } catch {
        if (generation.current === current && sequence.current === id)
          setError("请重新验证当前本地账号。");
      }
    };
    const dispose = api.subscribe(refresh);
    void refresh();
    return () => { generation.current++; dispose(); };
  }, [api, token]);

  const run = async (fn: (bridge: MiraIdApi, local: string) => Promise<MiraIdView | void>) => {
    if (!api || !token || busy) return;
    const current = generation.current;
    setBusy(true);
    setError("");
    try {
      const view = await fn(api, token);
      if (current === generation.current && view) {
        ++sequence.current;
        setState({ token, view });
      }
    } catch (e) {
      if (current === generation.current) setError(e instanceof Error ? e.message : "操作未完成");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };
  return { api, token, run, error, busy, view: token && state?.token === token ? state.view : undefined };
}
