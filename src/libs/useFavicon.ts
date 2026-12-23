import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { lookup } from "mrmime";
import { withQuery } from "ufo";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; favibun/1.2; +https://github.com/alrico88/favibun)";
const FETCH_TIMEOUT_MS = 5_000;
const RESOLVE_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 1 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_FAVICON_BYTES = 2 * 1024 * 1024;
const MAX_CANDIDATES = 8;

const PRIVATE_IP_BLOCKLIST = new BlockList();
PRIVATE_IP_BLOCKLIST.addSubnet("0.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("127.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.0.0.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.0.2.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("198.18.0.0", 15, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("198.51.100.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("203.0.113.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("224.0.0.0", 4, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("240.0.0.0", 4, "ipv4");
PRIVATE_IP_BLOCKLIST.addAddress("::", "ipv6");
PRIVATE_IP_BLOCKLIST.addAddress("::1", "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b::", 96, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b:1::", 48, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("100::", 64, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("2001:db8::", 32, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fc00::", 7, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fe80::", 10, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("ff00::", 8, "ipv6");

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

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type DnsLookupLike = (hostname: string) => Promise<Array<{ address: string }>>;

export interface FaviconOptions {
  fetchFn?: FetchLike;
  dnsLookupFn?: DnsLookupLike;
}

interface IconCandidate {
  href: string;
  score: number;
}

function stripBrackets(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    return PRIVATE_IP_BLOCKLIST.check(ip, "ipv4");
  }
  if (family === 6) {
    if (PRIVATE_IP_BLOCKLIST.check(ip, "ipv6")) return true;
    const mappedV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mappedV4?.[1]) return PRIVATE_IP_BLOCKLIST.check(mappedV4[1], "ipv4");
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (mappedHex?.[1] && mappedHex[2]) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return PRIVATE_IP_BLOCKLIST.check(v4, "ipv4");
    }
  }
  return false;
}

function isDisallowedHostname(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  return isIP(host) !== 0 && isBlockedIp(host);
}

export function normalizeTargetUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new InvalidUrlError("URL cannot be empty");
  }

  let withScheme: string;
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)) {
    withScheme = trimmed;
  } else if (/^[a-zA-Z][a-zA-Z\d+.-]*:(?!\d+(?:\/|$|\?|#))/.test(trimmed)) {
    throw new InvalidUrlError(`Unsupported protocol in URL: ${rawUrl}`);
  } else {
    withScheme = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new InvalidUrlError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InvalidUrlError(`Unsupported protocol: ${parsed.protocol}`);
  }

  if (isDisallowedHostname(parsed.hostname)) {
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

async function readBoundedArrayBuffer(
  res: Response,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new FaviconNotFoundError(`Response exceeds ${maxBytes} byte limit`);
  }

  if (!res.body) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new FaviconNotFoundError(`Response exceeds ${maxBytes} byte limit`);
    }
    return buf;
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
      throw new FaviconNotFoundError(`Response exceeds ${maxBytes} byte limit`);
    }
    chunks.push(value);
  }

  return new Blob(chunks).arrayBuffer();
}

function parseIconSize(sizes: string | null): number {
  if (!sizes) return 48;
  if (sizes.toLowerCase().includes("any")) return 256;
  const match = /(\d+)x(\d+)/i.exec(sizes);
  return match?.[1] ? Number(match[1]) : 48;
}

function scoreIcon(rel: string, sizes: string | null, type: string | null): number {
  const size = parseIconSize(sizes);
  const sizeScore = 1000 - Math.abs(size - 144);
  let bonus = 0;
  if (type?.toLowerCase().includes("svg")) bonus += 150;
  if (rel.includes("apple-touch-icon") || rel.includes("fluid-icon")) bonus += 100;
  if (rel.includes("mask-icon")) bonus -= 200;
  return sizeScore + bonus;
}

function extractHtmlIcons(html: string): {
  icons: IconCandidate[];
  manifestHref: string | null;
  baseHref: string | null;
} {
  const icons: IconCandidate[] = [];
  let manifestHref: string | null = null;
  let baseHref: string | null = null;

  new HTMLRewriter()
    .on("base[href]", {
      element(el) {
        if (!baseHref) {
          baseHref = el.getAttribute("href");
        }
      },
    })
    .on("link[href]", {
      element(el) {
        const rel = el.getAttribute("rel")?.toLowerCase().trim() ?? "";
        const href = el.getAttribute("href")?.trim();
        if (!href) return;

        if (rel === "manifest" && !manifestHref) {
          manifestHref = href;
          return;
        }

        if (rel.split(/\s+/).some((token) => token === "icon" || token.endsWith("-icon"))) {
          icons.push({
            href,
            score: scoreIcon(rel, el.getAttribute("sizes"), el.getAttribute("type")),
          });
        }
      },
    })
    .on("meta[name][content]", {
      element(el) {
        const name = el.getAttribute("name")?.toLowerCase().trim();
        const content = el.getAttribute("content")?.trim();
        if (name === "msapplication-tileimage" && content) {
          icons.push({ href: content, score: 900 });
        }
      },
    })
    .transform(html);

  return { icons, manifestHref, baseHref };
}

export function useFavicon(options: FaviconOptions = {}) {
  const fetchFn: FetchLike = options.fetchFn ?? fetch;
  const dnsLookupFn: DnsLookupLike =
    options.dnsLookupFn ?? ((host) => dnsLookup(host, { all: true }));

  async function assertPublicDestination(
    rawUrl: string,
    asUpstream = false,
  ): Promise<URL> {
    const ErrorClass = asUpstream ? FaviconNotFoundError : InvalidUrlError;
    let parsed: URL;
    try {
      parsed = normalizeTargetUrl(rawUrl);
    } catch (error) {
      if (asUpstream) {
        throw new FaviconNotFoundError(
          error instanceof Error ? error.message : "Disallowed upstream URL",
        );
      }
      throw error;
    }

    const host = stripBrackets(parsed.hostname);
    if (isIP(host) !== 0) {
      if (isBlockedIp(host)) {
        throw new ErrorClass(`Disallowed IP: ${host}`);
      }
      return parsed;
    }

    let records: Array<{ address: string }>;
    try {
      records = await dnsLookupFn(host);
    } catch {
      throw new FaviconNotFoundError(`Failed to resolve host: ${host}`);
    }

    if (records.length === 0 || records.some((r) => isBlockedIp(r.address))) {
      throw new ErrorClass(`Disallowed resolved IP for ${host}`);
    }

    return parsed;
  }

  async function fetchWithSafeRedirects(
    url: string,
    signal: AbortSignal,
    asUpstream: boolean,
  ): Promise<{ res: Response; finalUrl: string }> {
    let currentUrl = url;

    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      await assertPublicDestination(currentUrl, asUpstream || i > 0);

      const res = await fetchFn(currentUrl, {
        redirect: "manual",
        signal,
        headers: {
          "User-Agent": process.env.USER_AGENT || DEFAULT_USER_AGENT,
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          throw new FaviconNotFoundError(
            `Redirect without Location from ${currentUrl}`,
          );
        }
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }

      return { res, finalUrl: currentUrl };
    }

    throw new FaviconNotFoundError(`Too many redirects for ${url}`);
  }

  function getDefaultFavicon(url: string): string {
    const { host } = normalizeTargetUrl(url);
    return withQuery("https://ui-avatars.com/api/", { name: host });
  }

  async function resolveFavicon(url: string): Promise<string> {
    const normalized = await assertPublicDestination(url, false);
    const signal = AbortSignal.timeout(RESOLVE_TIMEOUT_MS);

    const candidates: IconCandidate[] = [];
    let baseUrl = normalized.href;

    try {
      const { res, finalUrl } = await fetchWithSafeRedirects(
        normalized.href,
        signal,
        true,
      );
      baseUrl = finalUrl;

      if (res.ok) {
        const htmlBuf = await readBoundedArrayBuffer(res, MAX_HTML_BYTES);
        const html = new TextDecoder().decode(htmlBuf);
        const { icons, manifestHref, baseHref } = extractHtmlIcons(html);

        if (baseHref) {
          try {
            baseUrl = new URL(baseHref, finalUrl).href;
          } catch {
            // Keep finalUrl when <base href> is malformed
          }
        }

        candidates.push(...icons);

        if (manifestHref) {
          try {
            const manifestUrl = new URL(manifestHref, baseUrl).href;
            const manifestRes = await fetchWithSafeRedirects(
              manifestUrl,
              signal,
              true,
            );
            if (manifestRes.res.ok) {
              const manifestBuf = await readBoundedArrayBuffer(
                manifestRes.res,
                MAX_MANIFEST_BYTES,
              );
              const manifest = JSON.parse(
                new TextDecoder().decode(manifestBuf),
              ) as { icons?: Array<{ src?: string; sizes?: string; type?: string }> };

              for (const icon of manifest.icons ?? []) {
                if (typeof icon.src === "string" && icon.src.trim()) {
                  candidates.push({
                    href: new URL(icon.src, manifestRes.finalUrl).href,
                    score: scoreIcon("icon", icon.sizes ?? null, icon.type ?? null),
                  });
                }
              }
            }
          } catch {
            // Manifest is optional; continue with HTML icons and /favicon.ico
          }
        }
      }
    } catch {
      // Fall through to /favicon.ico fallback
    }

    candidates.sort((a, b) => b.score - a.score);

    const seen = new Set<string>();
    const urlsToTry: string[] = [];
    for (const candidate of candidates) {
      if (urlsToTry.length >= MAX_CANDIDATES - 1) break;
      try {
        const resolved = candidate.href.startsWith("data:image/")
          ? candidate.href
          : new URL(candidate.href, baseUrl).href;
        if (!seen.has(resolved)) {
          seen.add(resolved);
          urlsToTry.push(resolved);
        }
      } catch {
        // Skip invalid hrefs
      }
    }

    const fallbackIco = `${new URL(baseUrl).origin}/favicon.ico`;
    if (!seen.has(fallbackIco)) {
      urlsToTry.push(fallbackIco);
    }

    for (const candidateUrl of urlsToTry) {
      if (candidateUrl.startsWith("data:image/")) {
        return candidateUrl;
      }

      try {
        const { res, finalUrl } = await fetchWithSafeRedirects(
          candidateUrl,
          signal,
          true,
        );
        if (!res.ok) continue;

        const contentType = inferContentType(
          finalUrl,
          res.headers.get("content-type"),
        );
        if (!contentType) continue;

        await res.body?.cancel();
        return finalUrl;
      } catch {
        // Try next candidate
      }
    }

    throw new FaviconNotFoundError(`No favicon found for ${normalized.host}`);
  }

  async function loadFavicon(url: string): Promise<LoadedFavicon> {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const { res, finalUrl } = url.startsWith("data:image/")
      ? { res: await fetchFn(url, { signal }), finalUrl: url }
      : await fetchWithSafeRedirects(url, signal, false);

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
