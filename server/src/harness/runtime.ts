import { workspaceResource } from "../tools/resources/workspace-resource.js";
import { writeTool } from "../tools/native/write.tool.js";
import { editTool } from "../tools/native/edit.tool.js";
import { moveTool } from "../tools/native/move.tool.js";
import { deleteTool } from "../tools/native/delete.tool.js";
import { applyPatchTool } from "../tools/native/apply-patch.tool.js";
import { grepTool } from "../tools/native/grep.tool.js";
import { globTool } from "../tools/native/glob.tool.js";
import { listTool } from "../tools/native/list.tool.js";
import {
  githubActionsTool,
  githubIssueTool,
  githubPullRequestTool,
  githubRepositoryTool,
} from "../tools/native/github-domain.tool.js";
import { readTool } from "../tools/native/read.tool.js";
import { terminalSessionCompatibilityTool, terminalTool } from "../tools/native/terminal-session.tool.js";
import { webSearchTool } from "../tools/native/web-search.tool.js";
import { webFetchTool } from "../tools/native/web-fetch.tool.js";
import { createBrowserAttachedTools } from "../tools/native/browser-attached.tool.js";
import { chujieLookTool } from "../tools/native/chujie-look.tool.js";
import { chujieActTool } from "../tools/native/chujie-act.tool.js";
import { resolveChujieReadiness } from "@/services/chujie-observation.service.js";
import {
  initializeExternalMcpDatabase,
  registerAllExternalMcpCapabilities,
} from "../mcp/external.js";
import { webSearchSettingsRepository } from "@/db/repositories/web-search-settings.repository.js";
import { registerTool, registerReadableResource } from "./registry.js";
import { reconcileWenshuOfficeHarnessCapabilities } from "./wenshu-office-capability.js";
import { resolveWebSearchHarnessRuntimeReadiness } from "./web-search-readiness.js";

let initialized = false;

export const initializeHarnessRuntime = () => {
  if (initialized) {
    return;
  }

  registerReadableResource(workspaceResource);
  registerTool(listTool);
  registerTool(globTool);
  registerTool(grepTool);
  registerTool(readTool);

  registerTool(writeTool);
  registerTool(editTool);
  registerTool(moveTool);
  registerTool(deleteTool);
  registerTool(applyPatchTool);

  // Register domain execution independently of Skills; only the native Agent
  // admission scope can disclose the migrated Office tools.
  reconcileWenshuOfficeHarnessCapabilities();

  registerTool(webSearchTool, {
    resolveReadiness: resolveWebSearchHarnessRuntimeReadiness,
  });
  registerTool(webFetchTool);

  // GitHub exposes exactly four stable domain tools. Legacy *_read implementations
  // remain internal delegates but are intentionally not registered as tools.
  registerTool(githubRepositoryTool);
  registerTool(githubIssueTool);
  registerTool(githubPullRequestTool);
  registerTool(githubActionsTool);

  registerTool(terminalTool);
  // Compatibility-only alias for persisted approvals/runs created before the
  // canonical terminal Tool migration. Exposure policy hides this alias from
  // new Agent planning. Remove it once no supported persisted run can contain
  // toolId "terminal_session" in pending approval/tool-call state.
  registerTool(terminalSessionCompatibilityTool);
  registerTool(chujieLookTool, { resolveReadiness: resolveChujieReadiness });
  registerTool(chujieActTool, { resolveReadiness: resolveChujieReadiness });
  for (const tool of createBrowserAttachedTools()) {
    registerTool(tool);
  }
  // External MCP persistence is optional at bootstrap time. Some callers
  // (notably route-level tests and early app startup before DB wiring) only
  // need the built-in harness tools. In those cases we should not fail
  // the whole server just because DATABASE_URL has not been resolved yet.
  if (process.env.DATABASE_URL) {
    initializeExternalMcpDatabase();
    registerAllExternalMcpCapabilities();
    webSearchSettingsRepository.initialize();
  }
  initialized = true;
};

export const resetHarnessRuntime = () => {
  initialized = false;
};
