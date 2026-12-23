import { lookup as dnsLookup } from "node:dns/promises";
import { faviconAsText } from "@victr/favicon-fetcher";
import { lookup } from "mrmime";
import { withQuery } from "ufo";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; favibun/1.2; +https://github.com/alrico88/favibun)";
const FETCH_TIMEOUT_MS = 5_000;
const RESOLVE_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
const MAX_FAVICON_BYTES = 2 * 1024 * 1024;
const NOT_FOUND_SENTINEL =
  "https://raw.githubusercontent.com/victrme/favicon-fetcher/main/package/icons/notfound.svg";

export class InvalidUrlError extends Error {
  constructor(message = "Invalid or disallowed URL") {
    super(message);
    this.name = "InvalidUrlError";
  }
}

export class FaviconNotFoundError extends Error {
  constructor(message = "Favicon not found") {
    super(message);
    this.name = "FaviconNotFoundError";
  }
}

export interface LoadedFavicon {
  data: ArrayBuffer;
  contentType: string;
}

export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  if (host.includes(":")) {
    return /^(fe80|fc|fd|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.))/i.test(
      host,
    );
  }

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;

  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function normalizeTargetUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new InvalidUrlError("URL cannot be empty");
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new InvalidUrlError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InvalidUrlError(`Unsupported protocol: ${parsed.protocol}`);
  }

  if (!parsed.hostname || isPrivateOrLocalHost(parsed.hostname)) {
    throw new InvalidUrlError(`Disallowed host: ${parsed.hostname || rawUrl}`);
  }

  return parsed;
}

async function assertPublicDestination(rawUrl: string): Promise<URL> {
  const parsed = normalizeTargetUrl(rawUrl);

  let records: Array<{ address: string }>;
  try {
    records = await dnsLookup(parsed.hostname, { all: true });
  } catch {
    throw new FaviconNotFoundError(`Failed to resolve host: ${parsed.hostname}`);
  }

  if (records.length === 0 || records.some((r) => isPrivateOrLocalHost(r.address))) {
    throw new InvalidUrlError(`Disallowed resolved IP for ${parsed.hostname}`);
  }

  return parsed;
}

function inferContentType(url: string, headerValue: string | null): string | null {
  const headerMime = headerValue?.split(";")[0]?.trim().toLowerCase();

  if (headerMime?.startsWith("image/")) {
    return headerMime;
  }

  if (
    headerMime &&
    headerMime !== "application/octet-stream" &&
    headerMime !== "binary/octet-stream"
  ) {
    return null;
  }

  const guessed = lookup(new URL(url).pathname);
  return guessed?.startsWith("image/") ? guessed : "image/png";
}

async function readBoundedArrayBuffer(
  res: Response,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new FaviconNotFoundError(`Favicon exceeds ${maxBytes} byte limit`);
  }

  if (!res.body) {
    return res.arrayBuffer();
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FaviconNotFoundError(`Favicon exceeds ${maxBytes} byte limit`);
    }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return out.buffer;
}

async function fetchWithSafeRedirects(
  url: string,
  fetchFn: typeof fetch,
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = url;

  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await assertPublicDestination(currentUrl);

    const res = await fetchFn(currentUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": process.env.USER_AGENT || DEFAULT_USER_AGENT,
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new FaviconNotFoundError(`Redirect without Location from ${currentUrl}`);
      }
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }

    return { res, finalUrl: currentUrl };
  }

  throw new FaviconNotFoundError(`Too many redirects for ${url}`);
}

export function useFavicon(fetchFn: typeof fetch = fetch) {
  function getDefaultFavicon(url: string): string {
    const { host } = normalizeTargetUrl(url);
    return withQuery("https://ui-avatars.com/api/", { name: host });
  }

  async function resolveFavicon(url: string): Promise<string> {
    const normalized = await assertPublicDestination(url);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new FaviconNotFoundError(`Timed out resolving ${normalized.host}`)),
        RESOLVE_TIMEOUT_MS,
      );
    });

    let resolved: string;
    try {
      resolved = await Promise.race([
        faviconAsText(normalized.origin, { check: "best" }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }

    if (!resolved || resolved === NOT_FOUND_SENTINEL) {
      throw new FaviconNotFoundError(`No favicon found for ${normalized.host}`);
    }

    if (!resolved.startsWith("data:image/")) {
      await assertPublicDestination(resolved);
    }

    return resolved;
  }

  async function loadFavicon(url: string): Promise<LoadedFavicon> {
    let res: Response;
    let finalUrl = url;

    if (url.startsWith("data:image/")) {
      res = await fetchFn(url);
    } else {
      ({ res, finalUrl } = await fetchWithSafeRedirects(url, fetchFn));
    }

    if (!res.ok) {
      throw new FaviconNotFoundError(
        `Failed to load favicon (${res.status}) from ${finalUrl}`,
      );
    }

    const contentType = inferContentType(
      finalUrl,
      res.headers.get("content-type"),
    );

    if (!contentType) {
      throw new FaviconNotFoundError(
        `Non-image response (${res.headers.get("content-type")}) from ${finalUrl}`,
      );
    }

    return {
      data: await readBoundedArrayBuffer(res, MAX_FAVICON_BYTES),
      contentType,
    };
  }

  return {
    getDefaultFavicon,
    resolveFavicon,
    loadFavicon,
  };
}
