# Web Frontend Initialization Plan

## Goal

Initialize `apps/web` as a Vite + React + TypeScript single-page application using TanStack Router file-based routing, Tailwind CSS v4, and shadcn/ui configured against Base UI with every current shadcn UI component vendored into the app.

This pass stops at project initialization and the component library. Product UI, dark-mode shell, web test tooling, API client/dev proxy, and Caddy/Tailscale/static-serving deployment wiring are out of scope.

## Locked Decisions

- **Workspace package:** Keep `@opencode-bazook/web`, version `0.1.0`, `private: true`. App-local components under `apps/web/src/components/ui`; no shared `packages/ui` package.
- **Scaffold:** TanStack CLI `create --router-only` with React + Vite, file-based routes, `--no-examples`, `--no-toolchain`, `--no-git`, `--no-install`, `--no-intent`, pnpm. Replace the boilerplate home route with minimal app copy. Keep generated TanStack Devtools (Router panel).
- **Aliases:** `#/*` only (`package.json#imports` and tsconfig path `#/* -> ./src/*`), with explicit extension imports such as `#/components/ui/button.tsx` and `#/lib/utils.ts`. shadcn `components.json` aliases use `#/components`, `#/components/ui`, `#/lib`, `#/lib/utils`, `#/hooks`. No `@/*` alias.
- **shadcn/ui:** Base UI primitives, `base-nova` style, `nova` preset, neutral base color, CSS variables, lucide icons, pointer cursor enabled, RTL disabled, `rsc: false`. Install **all available** `registry:ui` component files via `shadcn add --all` (currently 64 `.tsx` files; the registry index lists 65 entries, but `form` is an empty upstream stub with no source file).
- **Dependencies:** All direct web dependency versions live in the root `pnpm-workspace.yaml` catalog and are referenced as `catalog:`. Preserve scaffold pin/range styles (TanStack packages pinned exact; React/Vite/Tailwind/Base UI etc. preserve scaffold ranges), reuse existing catalog versions for shared tools (including `typescript` 7.1.2 and `@types/node` ^26.6.12). Verify TS 7/Vite/TanStack compatibility; report incompatibilities before changing shared versions.
- **pnpm build scripts:** Merge `allowBuilds: { esbuild: true, lightningcss: true }` into the root `pnpm-workspace.yaml`; do not keep a nested workspace file.
- **Tooling:** Use root `oxlint`/`oxfmt` only; no ESLint/Prettier/Biome. Extend `tsconfig.base.json`. Add a web `typecheck` script for root `pnpm typecheck`. Enable oxlint `react` and `jsx-a11y` plugins (including React Hooks rules); exclude `apps/web/src/components/ui/**` from oxlint, but still format it with oxfmt. Exclude `apps/web/src/routeTree.gen.ts` from both oxlint and oxfmt, and commit the generated route tree.
- **Scaffold metadata:** Keep `.cta.json`, `tsr.config.json`, and the `generate-routes` script with `@tanstack/router-cli`. Move the routeTree readonly/search-exclude settings to root `.vscode/settings.json`. Write a concise `apps/web/README.md`. Omit nested `.npmrc`, `pnpm-workspace.yaml`, `.gitignore`, and the generated README verbatim; merge only required ignore patterns into `apps/web/.gitignore`.
- **Docs/domain:** No ADR, GLOSSARY, or root README changes. Only this plan file and `apps/web/README.md` are added as docs.

## Implementation Steps

### 1. Scaffold TanStack Router app in staging

Run the TanStack CLI in a temporary directory so its nested workspace/config files cannot leak into the repo:

```bash
DO_NOT_TRACK=1 pnpx @tanstack/cli create web \
  --router-only \
  --framework React \
  --build-tool vite \
  --no-examples \
  --no-toolchain \
  --no-git \
  --no-install \
  --no-intent \
  --package-manager pnpm \
  -y
```

Use a project name matching the app folder (`web`) or normalize `.cta.json.projectName` to `web`. Copy the scaffold's source/config files into `apps/web` while preserving the existing `apps/web/package.json` metadata. Do not copy staged `node_modules`, lockfile, nested `.npmrc`, nested `pnpm-workspace.yaml`, nested `.gitignore`, or generated README verbatim.

### 2. Configure app manifest, TypeScript, and Vite

- `apps/web/package.json`:
  - Preserve `name: "@opencode-bazook/web"`, `version: "0.1.0"`, `private: true`.
  - Add `type: "module"`, `imports: { "#/*": "./src/*" }` (temporarily add shadcn-detectable package-import patterns for initialization; normalize after `shadcn init`, see Step 3).
  - Scripts: `dev` (`vite dev --port 3000`), `build` (`vite build`), `preview` (`vite preview`), `generate-routes` (`tsr generate`), `typecheck` (`tsc --noEmit`).
  - Replace direct dependency versions with `catalog:` entries after shadcn adds its dependencies (Step 5). Remove the scaffold's ignored `pnpm.onlyBuiltDependencies` field.
- `apps/web/tsconfig.json`:
  - Extend `../../tsconfig.base.json`; keep strict repo flags (`verbatimModuleSyntax`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, etc.).
  - Add bundler settings: `target: "ES2022"`, `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `module: "ESNext"`, `moduleResolution: "bundler"`, `resolvePackageJsonImports: true`, `jsx: "react-jsx"`, `types: ["vite/client"]`, `noEmit: true`, `paths: { "#/*": ["./src/*"] }`.
  - Remove the generated `@/*` path. Ensure `allowImportingTsExtensions` remains enabled for explicit `.tsx` imports.
- `apps/web/vite.config.ts`:
  - Keep `resolve: { tsconfigPaths: true }`.
  - Keep plugin order: `devtools()`, `tailwindcss()`, `tanstackRouter({ target: "react", autoCodeSplitting: true })`, then `viteReact()`.
- Replace generated `src/routes/index.tsx` boilerplate ("Welcome to TanStack Start") with minimal app copy; keep `src/routes/__root.tsx` with `Outlet` and TanStack Devtools. Format source in repo style (double quotes, semicolons).

### 3. Initialize shadcn/ui with Base UI and normalize aliases

Because `shadcn init` auto-detects component-scoped package-import patterns, temporarily add patterns such as `#components/*`, `#lib/*`, and `#hooks/*` (and matching tsconfig paths if needed) before init. Then run from `apps/web`:

```bash
pnpm dlx shadcn@latest init \
  -b base \
  -p nova \
  --css-variables \
  --pointer \
  --no-rtl \
  -y
```

Expected generated config:

- `style: "base-nova"`, `rsc: false`, `tsx: true`
- `tailwind.config: ""`, `tailwind.css: "src/styles.css"`, `baseColor: "neutral"`, `cssVariables: true`
- `iconLibrary: "lucide"`, `rtl: false`, pointer cursor enabled
- Theme tokens/font imports added to `src/styles.css` (nova preset includes Geist font and `shadcn/tailwind.css`)
- `src/lib/utils.ts` created

Then immediately normalize to the final alias scheme:

- `apps/web/package.json`: set `imports: { "#/*": "./src/*" }` only.
- `apps/web/tsconfig.json`: set `paths: { "#/*": ["./src/*"] }` only.
- `apps/web/components.json`: aliases `components: "#/components"`, `ui: "#/components/ui"`, `lib: "#/lib"`, `utils: "#/lib/utils"`, `hooks: "#/hooks"`.
- Verify with `pnpm dlx shadcn@latest info` that resolved paths point to `src/components`, `src/components/ui`, `src/lib`, `src/lib/utils`, and `src/hooks`. Confirm imports generated later use explicit extensions (e.g. `#/components/ui/button.tsx`).

### 4. Add all shadcn components

From `apps/web`:

```bash
pnpm dlx shadcn@latest add --all -y
```

- Install every available `@shadcn` `registry:ui` component file (currently 64 `.tsx` files, including chart, carousel, sidebar, calendar, and AI/chat components such as attachment/message/message-scroller/questionnaire/trace) plus registry dependencies, hooks, and libraries. The registry index lists 65 entries, but `form` is an empty upstream stub with no source file; do not fabricate one.
- Keep all generated files; do not prune unused components/dependencies.
- Expected locations: `src/components/ui/*.tsx` (64 files), `src/hooks/` (e.g. `use-mobile.ts`), `src/lib/utils.ts`.
- Verify command exits successfully, every registry component is present, and no unresolved alias/import paths remain. Some upstream components may retain harmless `"use client"` directives; leave vendored source as generated aside from formatting.

### 5. Normalize dependencies into root catalog and workspace config

- Collect every direct dependency added to `apps/web/package.json` by the scaffold and shadcn init/add.
- Add corresponding entries to root `pnpm-workspace.yaml` `catalog:`:
  - Preserve scaffold pin/range styles (TanStack packages exact; React/Vite/Tailwind/Base UI/Tailwind plugins etc. as scaffold ranges; shadcn-installed dependencies as reported).
  - Reuse existing catalog entries for shared tooling; keep `typescript: 7.1.2` and `@types/node: ^26.6.12`. Do not change existing shared catalog versions unless compatibility fails and the user approves.
- Replace all direct versions in `apps/web/package.json` with `"catalog:"`.
- Add `allowBuilds:
  esbuild: true
  lightningcss: true` to root `pnpm-workspace.yaml`; do not create `apps/web/pnpm-workspace.yaml` or `apps/web/.npmrc`.
- Run `pnpm install` from the repo root and update the lockfile.

### 6. Align formatting, linting, editor config, and ignores

- Root `.oxfmt.json` / `.oxfmtrc.json`: add `apps/web/src/routeTree.gen.ts` to `ignorePatterns`. Keep `components/ui` formatted.
- Root `.oxlintrc.json`:
  - Add `"react"` and `"jsx-a11y"` to `plugins` (alongside `"typescript"`); ensure React Hooks rules (`react/rules-of-hooks`, `react/exhaustive-deps`) are enforced as appropriate.
  - Add `ignorePatterns` for `apps/web/src/routeTree.gen.ts` and `apps/web/src/components/ui/**`.
  - Keep first-party web code and shadcn hooks/lib under lint; if shadcn hooks/lib conflict with strict repo rules, fix minimally or add a narrow override after reporting.
- Root `.vscode/settings.json`: routeTree readonly/search/watcher excludes from scaffold (`**/routeTree.gen.ts`).
- `apps/web/.gitignore`: merge needed scaffold patterns (e.g. `dist`, `.tanstack`, `*.local`, `.env`); avoid unnecessary root-wide ignores.
- Write concise `apps/web/README.md` covering Vite/TanStack Router SPA setup, scripts, `#/*` alias convention, shadcn `#/` aliases, and how to add components.

### 7. Validation gates

Run from repo root:

```bash
pnpm install
pnpm --filter @opencode-bazook/web run typecheck
pnpm typecheck
pnpm lint
pnpm format:check
pnpm --filter @opencode-bazook/web run build
pnpm test
```

Also verify:

- `pnpm --filter @opencode-bazook/web run generate-routes` leaves `routeTree.gen.ts` stable/clean.
- `pnpm dlx shadcn@latest info` reports the expected aliases/resolved paths and no missing components.
- `ls apps/web/src/components/ui/*.tsx | wc -l` equals 64 (all available registry UI files; registry `form` entry is an empty upstream stub).
- Smoke-test dev/preview route rendering (Vite dev server responds; home route loads, devtools plugin present).
- No nested `apps/web/.git`, `apps/web/.npmrc`, or `apps/web/pnpm-workspace.yaml`; existing `apps/server` untouched.

If TypeScript 7.1.2, Vite, TanStack tooling, or strict base tsconfig flags are incompatible with scaffold/shadcn-generated code, stop and report the failure before changing shared catalog versions or loosening base config.

## Expected Files

New:

- `docs/plans/web-frontend-init.md` (this plan)
- `apps/web/.cta.json`, `apps/web/.gitignore`, `apps/web/README.md`, `apps/web/components.json`, `apps/web/index.html`, `apps/web/tsr.config.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`
- `apps/web/src/main.tsx`, `apps/web/src/router.tsx`, `apps/web/src/routeTree.gen.ts`, `apps/web/src/styles.css`
- `apps/web/src/routes/__root.tsx`, `apps/web/src/routes/index.tsx`
- `apps/web/src/components/ui/*.tsx` (64 vendored components; registry `form` entry has no upstream source), `apps/web/src/hooks/*`, `apps/web/src/lib/utils.ts`
- root `.vscode/settings.json`

Modified:

- `apps/web/package.json`
- `pnpm-workspace.yaml` (catalog entries + `allowBuilds`)
- `pnpm-lock.yaml`
- `.oxlintrc.json`
- `.oxfmtrc.json`

## Out of Scope / Deferred

- Product screens, layouts, theme/dark-mode toggle/provider, and design refinements
- Web test setup (jsdom/RTL/browser tests/Playwright)
- API client, Vite dev proxy, and `apps/server` implementation
- Serving/deploying the SPA through Caddy, Tailscale, or the existing EC2 bootstrap
- ADR, GLOSSARY, or root README documentation updates
