import { DatabaseZap, FlaskConical, ScrollText } from "lucide-react";
import Logs from "./pages/Logs";
import Database from "./pages/Database";
import ClientTests from "./pages/ClientTests";
import ServerTests from "./pages/ServerTests";

export const DEVELOPMENT_TABS = [
  { path: "logs", labelKey: "settings.development.tabs.logs", Icon: ScrollText, Page: Logs },
  { path: "database", labelKey: "settings.development.tabs.database", Icon: DatabaseZap, Page: Database },
  { path: "client-tests", labelKey: "settings.development.tabs.clientTests", Icon: FlaskConical, Page: ClientTests },
  { path: "server-tests", labelKey: "settings.development.tabs.serverTests", Icon: FlaskConical, Page: ServerTests },
] as const;
