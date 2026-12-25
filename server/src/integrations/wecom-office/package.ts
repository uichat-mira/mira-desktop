import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ConnectorPackage } from "../../mcp/connector-packages.ts";

declare const __WECOM_OFFICE_BUNDLED__: boolean;
const directory = typeof __WECOM_OFFICE_BUNDLED__ !== "undefined"
  ? path.join(__dirname,"wecom-office","skills")
  : fileURLToPath(new URL("./skills/",import.meta.url));

export const wecomOfficePackage: ConnectorPackage = {
  id: "builtin~wecom-office", directory, requiredTool: "wecom_schedule_list",
  skills: [
    {name:"wecomcli-calendar",file:path.join(directory,"wecomcli-calendar/SKILL.md")},
    {name:"wecomcli-contact",file:path.join(directory,"wecomcli-contact/SKILL.md"),requiredTool:"wecom_contact_search"},
  ],
};
