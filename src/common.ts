// TODO: Why isn't this working even when the "dom" lib is enabled in tsconfig?
declare const browser: any;

export async function generateUrl(path: string, query: Array<string> = []) {
  // Create a valid URL to access the Joplin API.
  // I. e. add base URL and token.
  const { joplinScheme, joplinHost, joplinPort, joplinToken } =
    await browser.storage.local.get([
      "joplinScheme",
      "joplinHost",
      "joplinPort",
      "joplinToken",
    ]);
  const fullQuery = [...query, `token=${encodeURIComponent(joplinToken)}`];
  return `${joplinScheme}://${joplinHost}:${joplinPort}/${path}?${fullQuery.join(
    "&"
  )}`;
}

export async function getSetting(name: string) {
  // Convenience wrapper to get a setting from local storage.
  return (await browser.storage.local.get(name))[name];
}

// Fetch an URL, but abort after the given timeout. Otherwise a hung Joplin
// server would block the caller indefinitely.
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
