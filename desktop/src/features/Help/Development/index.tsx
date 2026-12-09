import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { DEVELOPMENT_TABS } from "./tabs";

export default function DevelopmentSettings() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const segment = pathname.split("/").filter(Boolean).at(-1);
  const activeTab = DEVELOPMENT_TABS.find(({ path }) => path === segment)?.path ?? DEVELOPMENT_TABS[0].path;
  const tabs = DEVELOPMENT_TABS.map(({ path, labelKey, Icon }) => ({
    value: path,
    label: (
      <span className="flex items-center gap-1.5">
        <Icon className="h-4 w-4" />
        {t(labelKey)}
      </span>
    ),
  }));

  return (
    <AppPageLayout
      miniTitle={t("app.navigation.help")}
      title={t("app.navigation.development")}
      contentWidth="full"
      contentClassName="gap-4 pt-6"
    >
      <SegmentedTabs value={activeTab} onChange={(value) => navigate(value)} items={tabs} />
      <div className="min-h-0 flex-1 overflow-hidden">
        <Outlet />
      </div>
    </AppPageLayout>
  );
}
