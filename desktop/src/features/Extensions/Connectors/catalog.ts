import type { ManualMcpServer } from "@/shared/api/tools";

type RemoteConfig = Extract<ManualMcpServer["config"], { url: string }>;
type Manifest = {
  name: string;
  logo: string;
  homepage: string;
  category: string;
  description: { zh: string; en: string };
  pricing: "account" | "limited" | "free" | "paid";
  provider: "official" | "community";
  publisher: string;
  mcpServers: Record<string, RemoteConfig>;
};

const manifests = import.meta.glob<Manifest>("./catalog/*.json", { eager: true, import: "default" });
const logos = import.meta.glob<string>("./catalog/*.{png,svg}", { eager: true, query: "?url", import: "default" });

export function catalogUrl(raw: string) {
  if (!URL.canParse(raw)) return raw;
  const url = new URL(raw);
  if (url.searchParams.has("key")) url.searchParams.set("key", "");
  // Keep template placeholders readable: URL would otherwise percent-encode < and >.
  return url.href.replace(/%3C([A-Z][A-Z0-9_]*)%3E/gi, (_, name: string) => `<${name}>`);
}

// Installed URLs replace template placeholders with real values. Only the placeholder spans are wildcards.
export function catalogEntryMatchesUrl(entryUrl: string, rawUrl: string) {
  const url = catalogUrl(rawUrl);
  if (!entryUrl.includes("<")) return entryUrl === url;
  const pattern = entryUrl.split(/(<[A-Z][A-Z0-9_]+>)/g).map(part =>
    /^<[A-Z][A-Z0-9_]+>$/.test(part) ? "[^/?#&]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  ).join("");
  return new RegExp(`^${pattern}$`).test(url);
}

// Catalog entries are templates, never registrations. Only the standard MCP JSON is editable.
export const catalog = Object.values(manifests).map(manifest => {
  const config = manifest.mcpServers[manifest.name];
  const hasAuthorization = Object.keys(config.headers ?? {}).some(name => name.toLowerCase() === "authorization");
  const auth = config.oauth?.flow === "device" ? "device"
    : config.auth || config.oauth ? "oauth"
    : hasAuthorization ? "token"
    : config.headers ? "headers"
    : new URL(config.url).searchParams.has("key") ? "queryKey"
    : "anonymous";
  return {
    ...manifest,
    auth,
    logo: logos["./catalog/" + manifest.logo],
    url: catalogUrl(config.url),
    json: JSON.stringify({ mcpServers: manifest.mcpServers }, null, 2),
  };
});

export type CatalogEntry = typeof catalog[number];

export function describeEntry(entry: CatalogEntry, language = "en") {
  return language.startsWith("zh") ? entry.description.zh : entry.description.en;
}
