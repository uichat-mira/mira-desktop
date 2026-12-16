type ArkPlanService = "code-plan" | "agent-plan";

const PLAN_API_PATH_PATTERN = /^\/api\/(plan|coding)\/(v\d+)$/i;
const OFFICIAL_ARK_HOST_PATTERN = /^ark\..+\.volces\.com$/i;

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");

const assertSupportedBaseUrl = (baseUrl: string) => {
  const normalized = trimTrailingSlash(baseUrl.trim());

  if (!normalized) {
    throw new Error("Ark Plan base URL is required");
  }

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error(`Ark Plan base URL is invalid: ${baseUrl}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Ark Plan base URL must use http or https");
  }

  return url;
};

const resolveServiceBaseUrl = (service: ArkPlanService, baseUrl: string) => {
  const url = assertSupportedBaseUrl(baseUrl);
  url.pathname = trimTrailingSlash(url.pathname);
  const match = url.pathname.match(PLAN_API_PATH_PATTERN);

  if (match) {
    const version = match[2];
    url.pathname = `/api/${service === "code-plan" ? "coding" : "plan"}/${version}`;
    url.search = "";
    return trimTrailingSlash(url.toString());
  }

  return trimTrailingSlash(url.toString());
};

const isOfficialArkHost = (baseUrl: string) => {
  try {
    return OFFICIAL_ARK_HOST_PATTERN.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
};

/**
 * The existing Ark model catalog is exposed by the coding endpoint even when
 * the saved connection uses the shared plan base URL.
 */
export const resolveArkPlanModelsUrl = (baseUrl: string) => {
  if (!isOfficialArkHost(baseUrl)) {
    return null;
  }

  try {
    return `${resolveServiceBaseUrl("code-plan", baseUrl)}/models`;
  } catch {
    return null;
  }
};
