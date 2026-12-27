import { useEffect, useState } from "react";
import { getCloudAccount, type CloudAccountView } from "@/shared/platform/cloudAccount";

const emptyView: CloudAccountView = {
  status: "checking", account: null, hostId: null, scopes: [],
  message: "", expiresAt: null, permissionsConfigured: false,
};

export function useCloudAccount(ownerId?: number) {
  const api = getCloudAccount();
  const [snapshot, setSnapshot] = useState<{ ownerId?: number; view: CloudAccountView }>();
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    if (!api || !ownerId) return;
    let active = true;
    let updated = false;
    const dispose = api.subscribe(view => {
      updated = true;
      if (active) setSnapshot({ ownerId, view });
    });
    void api.status().then(view => {
      if (active && !updated) setSnapshot({ ownerId, view });
    }).catch(() => {
      if (active && !updated) setError("无法读取 Mira ID 状态");
    });
    return () => { active = false; dispose(); };
  }, [api, ownerId]);

  const view = snapshot && snapshot.ownerId === ownerId ? snapshot.view : emptyView;
  const setView = (next: CloudAccountView) => setSnapshot({ ownerId, view: next });
  return { api, view, setView, error, setError };
}
