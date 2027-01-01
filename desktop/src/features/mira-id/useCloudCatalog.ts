import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/app/providers/AuthProvider";
import { getCloudServices, type CloudCatalog, type CloudServiceAction } from "@/shared/platform/cloudServices";

export function useCloudCatalog() {
  const { t } = useTranslation();
  const { session, isCheckingSession } = useAuth();
  const api = getCloudServices();
  const token = isCheckingSession ? undefined : session?.token;
  const scope = useMemo(() => api && token ? { api, token } : null, [api, token, session?.user.id]);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; value: CloudCatalog | null }>();
  const operationId = useRef(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setBusy(false);
    setFailed(false);
    if (!scope) {
      setSnapshot(undefined);
      return;
    }
    let revision = 0;
    const update = async () => {
      const current = ++revision;
      const value = await scope.api.status(scope.token).catch(() => null);
      if (current === revision) setSnapshot({ scope, value });
    };
    const unsubscribe = scope.api.subscribe(update);
    void update();
    return () => {
      ++revision;
      ++operationId.current;
      unsubscribe();
    };
  }, [scope]);

  const catalog = snapshot?.scope === scope ? snapshot?.value : undefined;
  const loading = Boolean(scope && catalog === undefined) || catalog?.phase === "loading";
  const stale = catalog?.phase === "unavailable";
  const warning = failed || catalog === null ? t("app.connectors.cloud.failed")
    : stale ? t("app.connectors.cloud.stale")
    : catalog?.conflicts ? t("app.connectors.cloud.conflict") : null;

  async function run(operation: () => Promise<void>) {
    const id = ++operationId.current;
    setBusy(true);
    setFailed(false);
    try {
      await operation();
    } catch {
      if (id === operationId.current) setFailed(true);
    } finally {
      if (id === operationId.current) setBusy(false);
    }
  }

  const brand = useCallback((appId: string) => scope
    ? scope.api.brand(scope.token, appId) : Promise.resolve(null), [scope]);

  const visible = Boolean(scope && catalog?.phase !== "hidden");
  return {
    apps: visible ? catalog?.apps ?? [] : [],
    visible,
    busy, loading, stale, warning, brand,
    refresh: () => scope && run(() => scope.api.refresh(scope.token)),
    change: (key: string, action: CloudServiceAction) =>
      scope && run(() => scope.api.change(scope.token, key, action)),
  };
}

export type CloudCatalogState = ReturnType<typeof useCloudCatalog>;
