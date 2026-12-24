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
  return url.href;
}

// Catalog entries are templates, never registrations. Only the standard MCP JSON is editable.
export const catalog = Object.values(manifests).map(manifest => {
  const config = manifest.mcpServers[manifest.name];
  const auth = config.oauth?.flow === "device" ? "device"
    : config.auth || config.oauth ? "oauth"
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
