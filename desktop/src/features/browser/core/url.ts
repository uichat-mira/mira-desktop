export const MAX_BROWSER_URL_LENGTH = 16 * 1024;

export type BrowserTarget = {
  readonly kind: "http" | "https";
  readonly url: string;
  readonly title: string;
};

export type BrowserAddressFailure =
  | "empty"
  | "invalid"
  | "protocol"
  | "credentials"
  | "application-origin";

export type BrowserAddressResult =
  | { readonly ok: true; readonly target: BrowserTarget }
  | { readonly ok: false; readonly reason: BrowserAddressFailure };

export function parseBrowserAddress(
  input: string,
  applicationOrigin?: string,
): BrowserAddressResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty" };
  }
  if (trimmed.length > MAX_BROWSER_URL_LENGTH) {
    return { ok: false, reason: "invalid" };
  }

  const explicitScheme = /^[A-Za-z][A-Za-z\d+.-]*:(?!\d+(?:[/?#]|$))/u.test(
    trimmed,
  );
  const candidate = explicitScheme ? trimmed : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  if (url.username || url.password) {
    return { ok: false, reason: "credentials" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "protocol" };
  }

  if (applicationOrigin && applicationOrigin !== "null") {
    try {
      if (url.origin === new URL(applicationOrigin).origin) {
        return { ok: false, reason: "application-origin" };
      }
    } catch {
      // An unavailable application origin must never broaden the allowlist.
    }
  }

  return {
    ok: true,
    target: {
      kind: url.protocol === "https:" ? "https" : "http",
      url: url.href,
      title: url.hostname,
    },
  };
}
