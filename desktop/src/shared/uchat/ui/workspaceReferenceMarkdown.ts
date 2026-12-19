import { defaultRehypePlugins } from "streamdown";
import { WORKSPACE_REFERENCE_PREFIX } from "@ui-chat-mira/core";

export const WORKSPACE_REFERENCE_TAG = "mira-workspace-reference";

type Node = {
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};

// Runs after the normal sanitizer and hardener; only transform an explicit
// Markdown destination. All other links retain Streamdown's original behavior.
const workspaceReferenceLinks = () => (tree: Node) => {
  const visit = (node: Node) => {
    if (node.tagName === "a" && typeof node.properties?.href === "string" &&
        node.properties.href.startsWith(WORKSPACE_REFERENCE_PREFIX)) {
      node.tagName = WORKSPACE_REFERENCE_TAG;
      node.properties = { href: node.properties.href };
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

export const workspaceReferenceRehypePlugins = [
  ...Object.values(defaultRehypePlugins),
  workspaceReferenceLinks,
];
