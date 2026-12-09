"use client";

import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useRoleModelConfigs } from "@/app/providers/RoleModelConfigProvider";

/**
 * Refresh model config when returning to chat so runtime gating stays in sync
 * with settings changes without remounting the whole assistant runtime.
 */
export function ChatRouteModelConfigRefresher() {
  const location = useLocation();
  const { refresh } = useRoleModelConfigs();

  useEffect(() => {
    if (!location.pathname.startsWith("/chat")) {
      return;
    }

    void refresh();
  }, [location.pathname, refresh]);

  return null;
}
