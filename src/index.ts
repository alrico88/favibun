import { Elysia, status, t } from "elysia";
import { openapi } from "@elysia/openapi";
import { rateLimit } from "elysia-rate-limit";
import { withQuery } from "ufo";
import pkg from "../package.json";
import {
  FaviconNotFoundError,
  InvalidUrlError,
  useFavicon,
} from "./libs/useFavicon";

const CACHE_CONTROL_HEADER = "public, max-age=86400";

function getPositiveIntEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function imageResponse(data: ArrayBuffer, contentType: string): Response {
  return new Response(data, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": CACHE_CONTROL_HEADER,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const urlQuerySchema = {
  query: t.Object({
    url: t.String({ minLength: 1 }),
  }),
};

export function createApp(faviconService = useFavicon()) {
  const requestsPerMin = getPositiveIntEnv(process.env.REQUESTS_PER_MIN, 200);

  return new Elysia()
    .use(
      openapi({
        path: "/swagger",
        documentation: {
          info: {
            title: pkg.name,
            version: pkg.version,
            description: "API to resolve and serve website favicons",
          },
        },
      }),
    )
    .use(
      rateLimit({
        duration: 60_000,
        max: requestsPerMin,
        countFailedRequest: true,
      }),
    )
    .get("/generic", urlQuerySchema, async ({ query: { url } }) => {
      try {
        const defaultUrl = faviconService.getDefaultFavicon(url);
        const { data, contentType } =
          await faviconService.loadFavicon(defaultUrl);

        return imageResponse(data, contentType);
      } catch (error) {
        if (error instanceof InvalidUrlError) {
          return status(400, error.message);
        }

        return status(502, "Failed to load generic avatar");
      }
    })
    .get("/image", urlQuerySchema, async ({ query: { url }, redirect }) => {
      try {
        const faviconUrl = await faviconService.resolveFavicon(url);
        const { data, contentType } =
          await faviconService.loadFavicon(faviconUrl);

        return imageResponse(data, contentType);
      } catch (error) {
        if (error instanceof InvalidUrlError) {
          return status(400, error.message);
        }

        return redirect(withQuery("/generic", { url }), 302);
      }
    })
    .get("/raw", urlQuerySchema, async ({ query: { url }, set }) => {
      try {
        const faviconUrl = await faviconService.resolveFavicon(url);
        set.headers["Cache-Control"] = CACHE_CONTROL_HEADER;
        return faviconUrl;
      } catch (error) {
        if (error instanceof InvalidUrlError) {
          return status(400, error.message);
        }
        if (error instanceof FaviconNotFoundError) {
          return status(404, error.message);
        }

        return status(502, "Failed to resolve favicon");
      }
    });
}

export const app = createApp();

if (import.meta.main) {
  const port = getPositiveIntEnv(process.env.PORT, 3000);
  app.listen(port);
  console.log(
    `🦊 Elysia is running at ${app.server?.hostname}:${app.server?.port}`,
  );
}
