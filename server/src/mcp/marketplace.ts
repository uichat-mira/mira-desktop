import { mcpBadRequest, mcpInternalError } from "../tools/core/errors.js";

const DEFAULT_REGISTRY_URL = "https://registry.modelcontextprotocol.io/v0.1/servers";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const REGISTRY_SYNC_TIMEOUT_MS = 10000;

type RegistryTransport = {
  type?: unknown;
  url?: unknown;
};

type RegistryPackage = {
  registry_type?: unknown;
  registryType?: unknown;
  identifier?: unknown;
  version?: unknown;
  transport?: RegistryTransport;
};

type RegistryServer = {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  version?: unknown;
  websiteUrl?: unknown;
  repository?: unknown;
  remotes?: unknown;
  packages?: unknown;
};

type RegistryEntry = {
  server?: RegistryServer;
  _meta?: Record<string, unknown>;
};

export type McpMarketplaceTransport =
  | {
      kind: "streamable-http";
      packageType: "remote";
      installable: true;
      label: string;
      url: string;
    }
  | {
      kind: "stdio";
      packageType: "npm";
      installable: true;
      label: string;
      command: string;
      args?: string[];
      packageIdentifier: string;
    }
  | {
      kind: "package";
      packageType: "pypi" | "oci" | "unknown";
      installable: false;
      label: string;
      packageIdentifier: string;
    };

export type McpMarketplaceServer = {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string | null;
  status: string | null;
  isLatest: boolean | null;
  publishedAt: string | null;
  updatedAt: string | null;
  websiteUrl: string | null;
  repositoryUrl: string | null;
  transports: McpMarketplaceTransport[];
  category?: string;
  categorySource?: "publisher" | "inferred" | "uncategorized";
};
export type McpMarketplaceRegistryEntry = {
  server: McpMarketplaceServer;
  raw: Record<string, unknown>;
};

export type McpMarketplaceRegistryPage = {
  entries: McpMarketplaceRegistryEntry[];
  nextCursor: string | null;
};

export type McpMarketplaceServersResult = {
  servers: McpMarketplaceServer[];
  metadata: {
    count: number;
    nextCursor: string | null;
    sourceUrl: string;
    cache: {
      hit: boolean;
      stale: boolean;
      cachedAt: string | null;
    };
  };
};

export type FetchMcpMarketplaceServersInput = {
  cursor?: string;
  limit?: number;
  query?: string;
  version?: "latest";
  updatedSince?: string;
  includeDeleted?: boolean;
  sourceUrl?: string;
  fetchImpl?: typeof fetch;
};

const officialMetaKey = "io.modelcontextprotocol.registry/official";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringOrNull = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

const booleanOrNull = (value: unknown) =>
  typeof value === "boolean" ? value : null;

const normalizeLimit = (value: number | undefined) => {
  if (value === undefined) {
    return DEFAULT_LIMIT;
  }

  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw mcpBadRequest(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }

  return value;
};

const normalizeRemoteTransport = (remote: RegistryTransport): McpMarketplaceTransport | null => {
  const type = stringOrNull(remote.type);
  if (type !== "streamable-http") {
    return null;
  }

  const url = stringOrNull(remote.url);
  if (!url) {
    return null;
  }

  return {
    kind: "streamable-http",
    packageType: "remote",
    installable: true,
    label: "Remote HTTP",
    url,
  };
};

const normalizePackageTransport = (pkg: RegistryPackage): McpMarketplaceTransport | null => {
  const transport = isRecord(pkg.transport) ? pkg.transport : null;
  if (!transport) {
    return null;
  }

  const type = stringOrNull(transport.type);
  if (type !== "stdio") {
    return null;
  }

  const identifier = stringOrNull(pkg.identifier);
  if (!identifier) {
    return null;
  }

  const registryType = stringOrNull(pkg.registry_type) ?? stringOrNull(pkg.registryType);
  if (registryType === "npm") {
    return {
      kind: "stdio",
      packageType: "npm",
      installable: true,
      label: "npm package",
      command: "npx",
      args: ["-y", identifier],
      packageIdentifier: identifier,
    };
  }

  if (registryType === "pypi") {
    return {
      kind: "package",
      packageType: "pypi",
      installable: false,
      label: "PyPI package",
      packageIdentifier: identifier,
    };
  }

  if (registryType === "oci") {
    return {
      kind: "package",
      packageType: "oci",
      installable: false,
      label: "OCI image",
      packageIdentifier: identifier,
    };
  }

  return {
    kind: "package",
    packageType: "unknown",
    installable: false,
    label: "Package",
    packageIdentifier: identifier,
  };
};

const normalizeTransports = (server: RegistryServer): McpMarketplaceTransport[] => {
  const remoteTransports = Array.isArray(server.remotes)
    ? server.remotes
        .filter(isRecord)
        .map((remote) => normalizeRemoteTransport(remote))
        .filter((transport): transport is McpMarketplaceTransport => Boolean(transport))
    : [];

  const packageTransports = Array.isArray(server.packages)
    ? server.packages
        .filter(isRecord)
        .map((pkg) => normalizePackageTransport(pkg))
        .filter((transport): transport is McpMarketplaceTransport => Boolean(transport))
    : [];

  return [...remoteTransports, ...packageTransports];
};

const normalizeServerEntry = (entry: RegistryEntry): McpMarketplaceServer | null => {
  const server = isRecord(entry.server) ? entry.server : null;
  if (!server) {
    return null;
  }

  const name = stringOrNull(server.name);
  if (!name) {
    return null;
  }

  const meta = isRecord(entry._meta?.[officialMetaKey])
    ? entry._meta[officialMetaKey]
    : {};
  const repository = isRecord(server.repository) ? server.repository : null;

  return {
    id: name,
    name,
    title: stringOrNull(server.title) ?? name,
    description: stringOrNull(server.description) ?? "",
    version: stringOrNull(server.version),
    status: stringOrNull(meta.status),
    isLatest: booleanOrNull(meta.isLatest),
    publishedAt: stringOrNull(meta.publishedAt),
    updatedAt: stringOrNull(meta.updatedAt),
    websiteUrl: stringOrNull(server.websiteUrl),
    repositoryUrl: repository ? stringOrNull(repository.url) : null,
    transports: normalizeTransports(server),
  };
};

export const normalizeMarketplaceRegistryPage = (
  payload: unknown,
): McpMarketplaceRegistryPage => {
  if (!isRecord(payload) || !Array.isArray(payload.servers)) {
    throw mcpInternalError("MCP registry response is missing servers[]");
  }

  const entries = payload.servers
    .filter(isRecord)
    .map((raw) => {
      const server = normalizeServerEntry(raw);
      return server ? { server, raw } : null;
    })
    .filter((entry): entry is McpMarketplaceRegistryEntry => Boolean(entry));
  const metadata = isRecord(payload.metadata) ? payload.metadata : {};

  return {
    entries,
    nextCursor: stringOrNull(metadata.nextCursor),
  };
};

export const normalizeMarketplaceServersPayload = (
  payload: unknown,
  sourceUrl: string,
  query?: string,
): McpMarketplaceServersResult => {
  const normalizedQuery = query?.trim().toLocaleLowerCase();
  const page = normalizeMarketplaceRegistryPage(payload);
  const servers = page.entries
    .map((entry) => entry.server)
    .filter((server) => {
      if (!normalizedQuery) {
        return true;
      }

      return [server.name, server.title, server.description]
        .join("\n")
        .toLocaleLowerCase()
        .includes(normalizedQuery);
    });

  const metadata =
    isRecord(payload) && isRecord(payload.metadata) ? payload.metadata : {};

  return {
    servers,
    metadata: {
      count: typeof metadata.count === "number" ? metadata.count : servers.length,
      nextCursor: stringOrNull(metadata.nextCursor),
      sourceUrl,
      cache: {
        hit: false,
        stale: false,
        cachedAt: null,
      },
    },
  };
};

export const fetchMcpMarketplaceRegistryPage = async (
  input: FetchMcpMarketplaceServersInput = {},
): Promise<McpMarketplaceRegistryPage> => {
  const sourceUrl = input.sourceUrl ?? DEFAULT_REGISTRY_URL;
  const url = new URL(sourceUrl);
  url.searchParams.set("limit", String(normalizeLimit(input.limit)));
  if (input.cursor?.trim()) url.searchParams.set("cursor", input.cursor.trim());
  if (input.query?.trim()) url.searchParams.set("search", input.query.trim());
  if (input.version === "latest") url.searchParams.set("version", "latest");
  if (input.updatedSince?.trim()) {
    url.searchParams.set("updated_since", input.updatedSince.trim());
  }
  if (typeof input.includeDeleted === "boolean") {
    url.searchParams.set("include_deleted", String(input.includeDeleted));
  }

  const response = await (input.fetchImpl ?? fetch)(url, {
    signal: AbortSignal.timeout(REGISTRY_SYNC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw mcpInternalError(
      `MCP registry request failed with status ${response.status}`,
    );
  }
  return normalizeMarketplaceRegistryPage(await response.json());
};
