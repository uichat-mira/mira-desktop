import AppPageLayout, { type AppPageLayoutProps } from "@/app/Layouts/AppPageLayout";

export type SettingsLayoutFrameProps = Omit<
  AppPageLayoutProps,
  "miniTitle" | "leading" | "titleIcon" | "contentWidth" | "headerVariant" | "windowChrome"
> & { miniTitle: string };

export default function SettingsLayoutFrame(props: SettingsLayoutFrameProps) {
  return <AppPageLayout {...props} contentWidth="full" windowChrome />;
}
