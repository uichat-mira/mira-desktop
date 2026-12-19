import { isWenshuCapabilityPackProvisioned } from "@/microapps/office-suite/capability-pack.js";
import { officeDocumentTool } from "@/tools/native/office-document.tool.js";
import { officePdfTool } from "@/tools/native/office-pdf.tool.js";
import { officePresentationTool } from "@/tools/native/office-presentation.tool.js";
import { officeSpreadsheetTool } from "@/tools/native/office-spreadsheet.tool.js";
import { registerTool } from "./registry.js";
import type { HarnessToolRuntimeReadinessResolver } from "./runtime-readiness.js";

export const WENSHU_OPTIONAL_CAPABILITY_IDS = [
  "office_document", "office_pdf", "office_spreadsheet", "office_presentation",
] as const;

const packReadiness: HarnessToolRuntimeReadinessResolver = () =>
  isWenshuCapabilityPackProvisioned()
    ? { state: "ready", reason: "Managed WenShu Office pack provisioned." }
    : { state: "unavailable", reason: "Install the managed WenShu Office pack in settings.", code: "wenshu_pack_missing" };

// The canonical Harness owns all four domain tools. Server-owned native Agent
// scope controls admission; Skill discovery itself grants no tool authority.
export const reconcileWenshuOfficeHarnessCapabilities = () => {
  const available = isWenshuCapabilityPackProvisioned();
  registerTool(officeDocumentTool);
  for(const tool of [officePdfTool, officeSpreadsheetTool, officePresentationTool])
    registerTool(tool, {resolveReadiness:packReadiness});
  return {
    runtimePackAvailable: available,
    capabilityIds: available ? [...WENSHU_OPTIONAL_CAPABILITY_IDS] : ["office_document"],
    registeredCapabilityIds: [...WENSHU_OPTIONAL_CAPABILITY_IDS],
  };
};
