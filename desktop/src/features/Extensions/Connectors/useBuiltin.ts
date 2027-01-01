import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type Access = { state: string; agentEnabled: boolean };
type LoadAccess = () => Promise<Access>;

export function useBuiltin(load: LoadAccess) {
  const { t } = useTranslation();
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const serial = useRef(0);
  const refresh = useCallback(
    async (request: LoadAccess) => {
      const id = ++serial.current;
      setBusy(true);
      setError(null);
      try {
        const status = await request();
        if (id === serial.current) setAccess(status);
      } catch (error) {
        if (id !== serial.current) return;
        setAccess(null);
        setError(error instanceof Error ? error.message : t("atlas.settings.agent.host"));
      } finally {
        if (id === serial.current) setBusy(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void refresh(load);
  }, [refresh, load]);

  return { access, busy, error, refresh };
}
