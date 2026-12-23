import { describe, expect, it } from "bun:test";
import {
  FaviconNotFoundError,
  InvalidUrlError,
  normalizeTargetUrl,
  useFavicon,
} from "../src/libs/useFavicon";

const publicDns = async () => [{ address: "93.184.216.34" }];

describe("normalizeTargetUrl", () => {
  it("normalizes bare domains and host:port to https", () => {
    expect(normalizeTargetUrl("github.com").href).toBe("https://github.com/");
    expect(normalizeTargetUrl("  alrico.es/about  ").href).toBe(
      "https://alrico.es/about",
    );
    expect(normalizeTargetUrl("example.com:8080").href).toBe(
      "https://example.com:8080/",
    );
    expect(normalizeTargetUrl("example.com:8080/app").href).toBe(
      "https://example.com:8080/app",
    );
  });

  it("preserves http and https URLs", () => {
    expect(normalizeTargetUrl("https://bun.sh/docs").href).toBe(
      "https://bun.sh/docs",
    );
    expect(normalizeTargetUrl("http://example.com").href).toBe(
      "http://example.com/",
    );
  });

  it("rejects empty and non-http(s) URLs", () => {
    for (const invalid of [
      "",
      "   ",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://example.com",
      "data:text/html,hi",
    ]) {
      expect(() => normalizeTargetUrl(invalid)).toThrow(InvalidUrlError);
    }
  });

  it("rejects localhost, private, reserved, multicast, and IPv6-mapped IP ranges", () => {
    for (const blocked of [
      "http://localhost:3000",
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1",
      "http://192.168.1.1",
      "http://172.16.0.1",
      "http://198.18.0.1",
      "http://224.0.0.1",
      "http://[::1]:8080",
      "http://[::ffff:7f00:1]/",
      "http://[fe90::1]/",
      "http://[64:ff9b::7f00:1]/",
      "http://service.internal",
      "http://printer.local",
    ]) {
      expect(() => normalizeTargetUrl(blocked)).toThrow(InvalidUrlError);
    }
  });
});

describe("useFavicon", () => {
  it("builds a properly encoded ui-avatars fallback URL", () => {
    const { getDefaultFavicon } = useFavicon();
    expect(getDefaultFavicon("https://github.com/alrico88/favibun")).toBe(
      "https://ui-avatars.com/api/?name=github.com",
    );
    expect(getDefaultFavicon("alrico.es")).toBe(
      "https://ui-avatars.com/api/?name=alrico.es",
    );
  });

  it("loads inline data:image/svg+xml URIs with accurate content-type", async () => {
    const { loadFavicon } = useFavicon();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

    const loaded = await loadFavicon(dataUri);
    expect(loaded.contentType).toBe("image/svg+xml");
    expect(new TextDecoder().decode(loaded.data)).toBe(svg);
  });

  it("resolves path-specific HTML and manifest icons by preferred size", async () => {
    const requested: string[] = [];
    const { resolveFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async (url) => {
        requested.push(url);
        if (url === "https://alrico88.github.io/favibun") {
          return new Response(
            `<html><head>
              <link rel="icon" sizes="16x16" href="/favibun/small.png">
              <link rel="manifest" href="/favibun/manifest.json">
            </head></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if (url === "https://alrico88.github.io/favibun/manifest.json") {
          return new Response(
            JSON.stringify({
              icons: [{ src: "icon-192.png", sizes: "192x192", type: "image/png" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "https://alrico88.github.io/favibun/icon-192.png") {
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        }
        return new Response(null, { status: 404 });
      },
    });

    const resolved = await resolveFavicon("https://alrico88.github.io/favibun");
    expect(resolved).toBe("https://alrico88.github.io/favibun/icon-192.png");
    expect(requested[0]).toBe("https://alrico88.github.io/favibun");
  });

  it("never fetches loopback/private targets from page links, manifests, or redirects", async () => {
    const requested: string[] = [];
    const { resolveFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async (url) => {
        requested.push(url);
        if (url === "https://attacker.example/") {
          return new Response(
            `<html><head>
              <link rel="icon" href="http://127.0.0.1:9999/icon.png">
              <link rel="manifest" href="http://127.0.0.1:9999/manifest.json">
            </head></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if (url === "https://attacker.example/favicon.ico") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:9999/redirected" },
          });
        }
        return new Response(null, { status: 404 });
      },
    });

    await expect(resolveFavicon("https://attacker.example")).rejects.toThrow(
      FaviconNotFoundError,
    );
    expect(requested.some((u) => u.includes("127.0.0.1"))).toBe(false);
  });

  it("blocks redirects to private/loopback addresses during loadFavicon without hitting them", async () => {
    const requested: string[] = [];
    const { loadFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async (url) => {
        requested.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/secret" },
        });
      },
    });

    await expect(loadFavicon("https://example.com/favicon.ico")).rejects.toThrow(
      FaviconNotFoundError,
    );
    expect(requested).toEqual(["https://example.com/favicon.ico"]);
  });

  it("rejects oversized favicon responses via Content-Length", async () => {
    const { loadFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async () =>
        new Response(new Uint8Array(16), {
          status: 200,
          headers: {
            "content-type": "image/png",
            "content-length": String(10 * 1024 * 1024),
          },
        }),
    });

    await expect(loadFavicon("https://example.com/huge.png")).rejects.toThrow(
      FaviconNotFoundError,
    );
  });

  it("rejects oversized streamed responses without Content-Length", async () => {
    const { loadFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const chunk = new Uint8Array(512 * 1024);
            for (let i = 0; i < 6; i++) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      },
    });

    await expect(loadFavicon("https://example.com/stream.png")).rejects.toThrow(
      FaviconNotFoundError,
    );
  });

  it("rejects non-image HTML 200 responses", async () => {
    const { loadFavicon } = useFavicon({
      dnsLookupFn: publicDns,
      fetchFn: async () =>
        new Response("<html>404</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    });

    await expect(loadFavicon("https://example.com/favicon.ico")).rejects.toThrow(
      FaviconNotFoundError,
    );
  });
});
