import { isWenshuCapabilityPackProvisioned } from "@/microapps/office-suite/capability-pack.js";
import { officeDocumentTool } from "@/mcp/tools/office-document.tool.js";
import { officePdfTool } from "@/mcp/tools/office-pdf.tool.js";
import { registerTool, unregisterTool } from "./registry.js";

export const WENSHU_OPTIONAL_CAPABILITY_IDS = [
  "office_document", "office_pdf", "office_spreadsheet", "office_presentation",
] as const;

// B: registered in the canonical Harness, not a separate Skill execution
// runtime. Admission is limited to the server-owned native Agent scope.
// C remains deferred. Runtime readiness is rechecked on every disclosure.
export const reconcileWenshuOfficeHarnessCapabilities = () => {
  const available = isWenshuCapabilityPackProvisioned();
  registerTool(officeDocumentTool);
  registerTool(officePdfTool, { resolveReadiness: () =>
    isWenshuCapabilityPackProvisioned()
      ? { state: "ready", reason: "Managed WenShu Office pack provisioned." }
      : { state: "unavailable", reason: "Install the managed WenShu Office pack in settings.", code: "wenshu_pack_missing" }
  });
  unregisterTool("office_spreadsheet");
  unregisterTool("office_presentation");
  return {
    runtimePackAvailable: available,
    capabilityIds: ["office_document", ...(available ? ["office_pdf"] : [])],
    registeredCapabilityIds: ["office_document", "office_pdf"],
  };
};
