# Web

Vite + React + TypeScript single-page app with TanStack Router file-based routing, Tailwind CSS v4, and shadcn/ui on Base UI.

## Scripts

Run from `apps/web`, or from the repo root with `pnpm --filter @opencode-bazook/web run <script>`.

| Script            | Description                                          |
| ----------------- | ---------------------------------------------------- |
| `dev`             | Start the Vite dev server on port 3000               |
| `build`           | Build into `dist/` and verify production headers     |
| `preview`         | Serve the production build locally                   |
| `verify:headers`  | Check security headers on the built `dist/` output   |
| `generate-routes` | Regenerate `src/routeTree.gen.ts` from `src/routes/` |
| `typecheck`       | Run TypeScript with `--noEmit`                       |

`src/routeTree.gen.ts` is generated and committed. Do not edit it by hand; it is excluded from linting and formatting. Routes live in `src/routes/` and follow TanStack Router file-based conventions.

## Security headers

`src/lib/security-headers.ts` is the single source of truth for the Content Security Policy and response headers. Vite applies the development policy to `server.headers` and the production policy to `preview.headers`.

`build` emits `dist/_headers` from `createSecurityHeaders("production")` for static hosts that consume the `_headers` format (Cloudflare Pages, Netlify), then runs `scripts/verify-production-headers.ts`. The script rejects a missing or stale `dist/_headers` and HTML containing CSP-blocked inline scripts, styles, or event handlers, starts Vite preview, and asserts the full production header set on `/`, `/connect`, and every built script and stylesheet asset. `verify:headers` runs the same check against an existing `dist/`.

The chosen production web host or CDN must emit the same headers from `createSecurityHeaders("production")` in front of `dist/`; a host that does not consume `_headers` must configure equivalent headers from that function. Do not rely on an `index.html` meta tag: `frame-ancestors` only works as a real HTTP response header. Production CSP keeps the broad `http://127.0.0.1:*` connect source because the Local connector `PORT` is configurable at runtime; narrow it once the connector port is fixed and known at web build time.

## Aliases

The only path alias is `#/*` mapped to `./src/*` in both `package.json#imports` and `tsconfig.json#paths`. There is no `@/*` alias.

Imports must use explicit file extensions:

```ts
import { Button } from "#/components/ui/button.tsx";
import { cn } from "#/lib/utils.ts";
```

## shadcn/ui

Configuration lives in `components.json`:

- Style: `base-nova` (Base UI primitives, `nova` preset)
- Tailwind: CSS variables, `neutral` base color, `src/styles.css`
- Icons: `lucide`
- Pointer cursor enabled, RTL disabled, `rsc: false`
- Aliases: `components` -> `#/components`, `ui` -> `#/components/ui`, `lib` -> `#/lib`, `utils` -> `#/lib/utils`, `hooks` -> `#/hooks`

All available registry UI components are vendored in `src/components/ui/` (64 `.tsx` files). The registry index lists 65 entries, but `form` is an empty upstream stub with no source file, so no `form.tsx` exists.

Add a component from `apps/web` so `components.json` is detected:

```bash
cd apps/web
pnpm dlx shadcn@latest add <component>
```

New dependencies should be added to the root `pnpm-workspace.yaml` catalog and referenced as `catalog:` in `apps/web/package.json`.

## Tooling

Lint, format, typecheck, and tests are configured at the repo root. Web UI components in `src/components/ui/` are excluded from oxlint (but still formatted). Use root scripts and filters rather than adding local tool configurations.

## Interaction test helpers

Renderer interaction tests use `// @vitest-environment happy-dom` and the shared helpers in `test/`:

- `test/render.ts` exports a disposable `render` screen, `act`, `flush`, `waitFor`, and `waitForText`. Hold a screen with `await using screen = await render(element)` so React unmounts and the container is removed even when a test fails.
- `test/connector-harness.ts` creates fake connector storage, saves a test session, records fetch requests, and returns connector atoms with an `AtomRegistry`; tests still dispose their registry in `finally`.
- `test/async.ts` provides deferred promises.
- `test/dom.ts` and `test/alert-dialog.ts` provide shared button, input, and alert-dialog interaction helpers.

Keep scenario-specific fixtures, assertions, and domain setup local to each test file.
