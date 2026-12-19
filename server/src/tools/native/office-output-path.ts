import fs from "node:fs";
import path from "node:path";
import { getWorkspaceRoot, resolveWorkspaceWritePath } from "../workspace.js";
import { mcpBadRequest } from "../core/errors.js";

/** Output aliases must not turn an approved write into an overwrite of another
 * file, including dangling links that the generic existence check cannot see. */
export function resolveOfficeOutputPath(value: string) {
  const resolved = resolveWorkspaceWritePath(value);
  const root = getWorkspaceRoot();
  let candidate = resolved;
  while (candidate !== root) {
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) {
      throw mcpBadRequest("Office output must not target a linked path.");
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) throw mcpBadRequest("Office output is outside workspace.");
    candidate = parent;
  }
  return resolved;
}
