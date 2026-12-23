import { describe, expect, it } from "bun:test";
import {
  InvalidUrlError,
  normalizeTargetUrl,
  useFavicon,
} from "../src/libs/useFavicon";

describe("normalizeTargetUrl", () => {
  it("normalizes bare domains to https", () => {
    expect(normalizeTargetUrl("github.com").href).toBe("https://github.com/");
    expect(normalizeTargetUrl("  alrico.es/about  ").href).toBe(
      "https://alrico.es/about",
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
    expect(() => normalizeTargetUrl("")).toThrow(InvalidUrlError);
    expect(() => normalizeTargetUrl("   ")).toThrow(InvalidUrlError);
    expect(() => normalizeTargetUrl("file:///etc/passwd")).toThrow(
      InvalidUrlError,
    );
    expect(() => normalizeTargetUrl("javascript:alert(1)")).toThrow(
      InvalidUrlError,
    );
    expect(() => normalizeTargetUrl("ftp://example.com")).toThrow(
      InvalidUrlError,
    );
  });

  it("rejects localhost and private IP ranges (SSRF protection)", () => {
    for (const blocked of [
      "http://localhost:3000",
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1",
      "http://192.168.1.1",
      "http://172.16.0.1",
      "http://[::1]:8080",
      "http://service.internal",
      "http://printer.local",
    ]) {
      expect(() => normalizeTargetUrl(blocked)).toThrow(InvalidUrlError);
    }
  });
});

describe("useFavicon", () => {
  const { getDefaultFavicon, loadFavicon } = useFavicon();

  it("builds a properly encoded ui-avatars fallback URL", () => {
    expect(getDefaultFavicon("https://github.com/alrico88/favibun")).toBe(
      "https://ui-avatars.com/api/?name=github.com",
    );
    expect(getDefaultFavicon("alrico.es")).toBe(
      "https://ui-avatars.com/api/?name=alrico.es",
    );
  });

  it("loads inline data:image/svg+xml URIs with accurate content-type", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

    const loaded = await loadFavicon(dataUri);
    expect(loaded.contentType).toBe("image/svg+xml");
    expect(new TextDecoder().decode(loaded.data)).toBe(svg);
  });
});
