import { faviconAsText } from "@victr/favicon-fetcher";
import { lookup } from "mrmime";
import { withQuery } from "ufo";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; favibun/1.2; +https://github.com/alrico88/favibun)";
const FETCH_TIMEOUT_MS = 5_000;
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

function isPrivateOrLocalHost(hostname: string): boolean {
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

export function useFavicon() {
  function getDefaultFavicon(url: string): string {
    const { host } = normalizeTargetUrl(url);
    return withQuery("https://ui-avatars.com/api/", { name: host });
  }

  async function resolveFavicon(url: string): Promise<string> {
    const normalized = normalizeTargetUrl(url);
    const resolved = await faviconAsText(normalized.href, { check: "all" });

    if (!resolved || resolved === NOT_FOUND_SENTINEL) {
      throw new FaviconNotFoundError(`No favicon found for ${normalized.host}`);
    }

    if (!resolved.startsWith("data:image/")) {
      normalizeTargetUrl(resolved);
    }

    return resolved;
  }

  async function loadFavicon(url: string): Promise<LoadedFavicon> {
    if (!url.startsWith("data:image/")) {
      normalizeTargetUrl(url);
    }

    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": process.env.USER_AGENT || DEFAULT_USER_AGENT,
      },
    });

    if (!res.ok) {
      throw new FaviconNotFoundError(
        `Failed to load favicon (${res.status}) from ${url}`,
      );
    }

    const contentType = inferContentType(
      res.url || url,
      res.headers.get("content-type"),
    );

    if (!contentType) {
      throw new FaviconNotFoundError(
        `Non-image response (${res.headers.get("content-type")}) from ${url}`,
      );
    }

    return {
      data: await res.arrayBuffer(),
      contentType,
    };
  }

  return {
    getDefaultFavicon,
    resolveFavicon,
    loadFavicon,
  };
}
