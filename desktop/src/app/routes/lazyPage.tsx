import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { RouteErrorBoundary } from "@/shared/ui/ErrorBoundary";
import { FullPageStatus } from "@/shared/ui/FullPageStatus";

function LoadingPage() {
  const { t } = useTranslation();
  return <FullPageStatus message={t("common.status.loading")} />;
}

// Keep a failed import inside the page, below the shared chat and workbench providers.
export function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  return {
    lazy: async () => ({ Component: (await load()).default }),
    HydrateFallback: LoadingPage,
    ErrorBoundary: RouteErrorBoundary,
  };
}
