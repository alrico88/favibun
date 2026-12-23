import { describe, expect, it } from "bun:test";
import { treaty } from "@elysia/eden";
import { createApp } from "../src/index";
import {
  FaviconNotFoundError,
  InvalidUrlError,
  type LoadedFavicon,
} from "../src/libs/useFavicon";

function makeFakeService(overrides?: {
  resolveFavicon?: (url: string) => Promise<string>;
  loadFavicon?: (url: string) => Promise<LoadedFavicon>;
  getDefaultFavicon?: (url: string) => string;
}) {
  const pngBytes = new Uint8Array([137, 80, 78, 71]).buffer;
  const svgBytes = new TextEncoder().encode("<svg/>").buffer;

  return {
    getDefaultFavicon:
      overrides?.getDefaultFavicon ??
      ((url: string) => {
        if (url.includes("localhost")) throw new InvalidUrlError();
        return "https://ui-avatars.com/api/?name=example.com";
      }),
    resolveFavicon:
      overrides?.resolveFavicon ??
      (async (url: string) => {
        if (url.includes("localhost")) throw new InvalidUrlError();
        if (url.includes("missing.example")) throw new FaviconNotFoundError();
        return "https://example.com/icon.svg";
      }),
    loadFavicon:
      overrides?.loadFavicon ??
      (async (url: string) => {
        if (url.endsWith(".svg")) {
          return { data: svgBytes, contentType: "image/svg+xml" };
        }
        return { data: pngBytes, contentType: "image/png" };
      }),
  };
}

describe("favibun API (Eden Treaty)", () => {
  it("GET /raw returns the resolved favicon URL with Cache-Control", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { data, error, status, response } = await api.raw.get({
      query: { url: "https://example.com" },
    });

    expect(error).toBeNull();
    expect(status).toBe(200);
    expect(data).toBe("https://example.com/icon.svg");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
  });

  it("GET /raw returns 404 when favicon is not found", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { error, status } = await api.raw.get({
      query: { url: "https://missing.example" },
    });

    expect(status).toBe(404);
    expect(error).not.toBeNull();
  });

  it("GET /raw returns 400 for disallowed/invalid URLs", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { error, status } = await api.raw.get({
      query: { url: "http://localhost:8080" },
    });

    expect(status).toBe(400);
    expect(error).not.toBeNull();
  });

  it("GET /raw returns 422 when url query is empty", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { error, status } = await api.raw.get({
      query: { url: "" },
    });

    expect(status).toBe(422);
    expect(error).not.toBeNull();
  });

  it("GET /image returns image response with accurate Content-Type and 1-day Cache-Control", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { data, response, error, status } = await api.image.get({
      query: { url: "https://example.com" },
    });

    expect(error).toBeNull();
    expect(status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(data).toBeTruthy();
  });

  it("GET /image returns 400 for disallowed/invalid URLs", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { error, status } = await api.image.get({
      query: { url: "http://localhost:8080" },
    });

    expect(status).toBe(400);
    expect(error).not.toBeNull();
  });

  it("GET /generic returns fallback avatar with Content-Type and Cache-Control", async () => {
    const app = createApp(makeFakeService());
    const api = treaty(app);

    const { error, status, response } = await api.generic.get({
      query: { url: "https://example.com" },
    });

    expect(error).toBeNull();
    expect(status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("GET /generic returns 502 if upstream avatar service fails instead of recursing", async () => {
    const app = createApp(
      makeFakeService({
        loadFavicon: async () => {
          throw new Error("network down");
        },
      }),
    );
    const api = treaty(app);

    const { error, status } = await api.generic.get({
      query: { url: "https://example.com" },
    });

    expect(status).toBe(502);
    expect(error).not.toBeNull();
  });
});

describe("favibun API (app.handle Web Standard Request)", () => {
  it("GET /image redirects (302) to /generic when favicon is not found", async () => {
    const app = createApp(makeFakeService());
    const res = await app.handle(
      new Request("http://localhost/image?url=https://missing.example"),
    );

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!, "http://localhost");
    expect(location.pathname).toBe("/generic");
    expect(location.searchParams.get("url")).toBe("https://missing.example");
  });

  it("GET /swagger and /swagger/json serve OpenAPI documentation", async () => {
    const app = createApp(makeFakeService());

    const uiRes = await app.handle(new Request("http://localhost/swagger"));
    expect(uiRes.status).toBe(200);

    const specRes = await app.handle(
      new Request("http://localhost/swagger/json"),
    );
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      info?: { title?: string };
      paths?: Record<string, unknown>;
    };
    expect(spec.info?.title).toBe("favibun");
    expect(spec.paths).toHaveProperty("/image");
    expect(spec.paths).toHaveProperty("/raw");
    expect(spec.paths).toHaveProperty("/generic");
  });
});
