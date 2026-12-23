# favibun

API to resolve and serve website favicons using [Bun](https://bun.sh/) and [Elysia](https://elysiajs.com/).

## Endpoints

- `GET /image?url=<url>` — Returns the resolved favicon image (redirects to `/generic` if none is found).
- `GET /raw?url=<url>` — Returns the resolved favicon URL as plain text.
- `GET /generic?url=<url>` — Returns a generated fallback avatar for the domain.
- `GET /swagger` — Interactive OpenAPI documentation.

## Environment Variables

- `PORT` — Port to listen on (default: `3000`).
- `REQUESTS_PER_MIN` — Rate limit per client per minute (default: `200`).
- `USER_AGENT` — Custom `User-Agent` header when fetching favicons.

## Development

```bash
bun install
bun run dev
```

Run tests and typecheck:

```bash
bun test
bun run typecheck
```
