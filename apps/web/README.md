# Web

Vite + React + TypeScript single-page app with TanStack Router file-based routing, Tailwind CSS v4, and shadcn/ui on Base UI.

## Scripts

Run from `apps/web`, or from the repo root with `pnpm --filter @opencode-bazook/web run <script>`.

| Script            | Description                                          |
| ----------------- | ---------------------------------------------------- |
| `dev`             | Start the Vite dev server on port 3000               |
| `build`           | Build the production bundle into `dist/`             |
| `preview`         | Serve the production build locally                   |
| `generate-routes` | Regenerate `src/routeTree.gen.ts` from `src/routes/` |
| `typecheck`       | Run TypeScript with `--noEmit`                       |

`src/routeTree.gen.ts` is generated and committed. Do not edit it by hand; it is excluded from linting and formatting. Routes live in `src/routes/` and follow TanStack Router file-based conventions.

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
