import { DatabaseZap, FlaskConical, ScrollText } from "lucide-react";

export const DEVELOPMENT_TABS = [
  { path: "logs", labelKey: "settings.development.tabs.logs", Icon: ScrollText, load: () => import("./pages/Logs") },
  { path: "database", labelKey: "settings.development.tabs.database", Icon: DatabaseZap, load: () => import("./pages/Database") },
  { path: "client-tests", labelKey: "settings.development.tabs.clientTests", Icon: FlaskConical, load: () => import("./pages/ClientTests") },
  { path: "server-tests", labelKey: "settings.development.tabs.serverTests", Icon: FlaskConical, load: () => import("./pages/ServerTests") },
] as const;
