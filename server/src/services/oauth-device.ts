// RFC 8628 form and polling rules for connector device sign-in.
export const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

export function deviceTokenForm(clientId: string, deviceCode: string) {
  return new URLSearchParams({ client_id: clientId, device_code: deviceCode, grant_type: deviceGrant });
}

export function slowDown(current: number, suggested?: number) {
  return Math.max(suggested ?? current + 5, current + 5);
}

export function postOAuthForm(url: string, body: URLSearchParams, options: Pick<RequestInit, "signal" | "redirect"> = {}) {
  return fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body,
    ...options,
  });
}
