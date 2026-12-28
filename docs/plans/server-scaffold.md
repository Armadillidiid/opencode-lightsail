# Server Initial Scaffolding Plan

## Goal

Create the initial `apps/server` scaffold for the **Local connector**: a schema-first Effect HTTP API served by Node on loopback with a single unauthenticated `GET /health` endpoint, runnable directly from TypeScript with package scripts and an in-process test.

This pass stops at the runnable server scaffold and health endpoint. CDK/AWS operations, browser-only auth/token gating, CORS, CLI packaging/publishing, and frontend integration are out of scope.

> **Superseded for later work:** The contract extraction, browser-only auth, consent, Origin/Host validation, CORS/PNA, and CSP decisions are recorded in [ADR 0003: Local connector authentication and threat model](../adr/0003-local-connector-auth.md) and the accepted [Local connector transport recommendation](local-connector-transport-recommendation.md). In particular, the health contract moves from `apps/server/src/api.ts` to the shared `@opencode-bazook/contracts` package, and the deferred auth/security/consent items below are governed by those documents. The original scaffold plan content is retained as historical implementation context.

## References

Load these before implementing:

- **Effect skill:** [.opencode/skills/effect/SKILL.md](../../.opencode/skills/effect/SKILL.md) — repo Effect workflow and house rules.
- **Effect v4 HTTP basics:** [.opencode/references/effect/ai-docs/src/51_http-server/10_basics.ts](../../.opencode/references/effect/ai-docs/src/51_http-server/10_basics.ts) — schema-first `HttpApi`, handlers, `HttpRouter.serve`, `NodeHttpServer`.
- **Effect v4 HTTP testing:** [.opencode/references/effect/ai-docs/src/51_http-server/20_testing.ts](../../.opencode/references/effect/ai-docs/src/51_http-server/20_testing.ts) — `HttpApiTest.groups` in-memory tests.
- **Effect v4 fixture API:** [.opencode/references/effect/ai-docs/src/51_http-server/fixtures/api/System.ts](../../.opencode/references/effect/ai-docs/src/51_http-server/fixtures/api/System.ts) — group/endpoint definition style.
- **Node HTTP server layer:** [.opencode/references/effect/packages/platform/node/src/NodeHttpServer.ts](../../.opencode/references/effect/packages/platform/node/src/NodeHttpServer.ts) — `layer`, `layerConfig`, `layerTest`, options.
- **HttpApi API source:** [.opencode/references/effect/packages/effect/src/http-api/HttpApi.ts](../../.opencode/references/effect/packages/effect/src/http-api/HttpApi.ts), [HttpApiBuilder.ts](../../.opencode/references/effect/packages/effect/src/http-api/HttpApiBuilder.ts), [HttpApiTest.ts](../../.opencode/references/effect/packages/effect/src/http-api/HttpApiTest.ts).
- **Local connector background:** [/tmp/opencode/handoff-local-connector.md](/tmp/opencode/handoff-local-connector.md) — Drizzle Studio / npmx browser↔localhost connector research.
- **Domain docs:** [GLOSSARY.md](../../GLOSSARY.md) (Local connector), [docs/agents/domain.md](../../docs/agents/domain.md).

## Locked Decisions

- **Workspace package:** Keep `@opencode-bazook/server`, version `0.1.0`, `private: true`. Add `type: "module"`. No `bin` field or publish metadata yet.
- **Role:** `apps/server` is the Local connector. It runs on the operator's computer and later proxies hosted-frontend requests to the AWS infrastructure-as-code layer. It has no relationship to the OpenCode server process on the Instance.
- **HTTP layer:** Effect v4 schema-first `HttpApi` using `effect/http` and `effect/http-api`. Define the API in a client-shareable module separate from handler/server wiring.
- **Health contract:** `GET /health` returns `200` JSON `{ "status": "ok" }` with no auth, dependency checks, CORS headers, or extra endpoints.
- **Bind and port:** Bind strictly to loopback `127.0.0.1`, never `0.0.0.0`. Default port `48456`. Allow `PORT` environment override; fail fast on an invalid or out-of-range port.
- **Runtime:** Node 24 with `@effect/platform-node` and `NodeRuntime.runMain`. Run TypeScript sources directly with Node's native type stripping; no bundler or build output.
- **Dependencies:** Use root `pnpm-workspace.yaml` catalog entries with `catalog:` references. Add Effect `4.2.2` packages (`effect`, `@effect/platform-node`, dev dependency `@effect/vitest`); reuse existing catalog entries for `@types/node` and `vitest`.
- **Tooling:** Extend `tsconfig.base.json`, add `dev`, `start`, `typecheck`, and `test` scripts. Use root `oxlint`/`oxfmt` and root `vitest`. Add no nested formatter/linter/test config.
- **Tests:** One in-process test through `HttpApiTest` (no real port bind) asserting the typed health call and payload.
- **Domain docs:** The term **Local connector** is already added to `GLOSSARY.md`. ~~No ADR yet; the later auth/CORS security model may warrant one when decided.~~ Superseded: the auth/security model is decided in [ADR 0003](../adr/0003-local-connector-auth.md).

## Implementation Steps

### 1. Configure package manifest and catalog

- `apps/server/package.json`:
  - Keep `name: "@opencode-bazook/server"`, `version: "0.1.0"`, `private: true`.
  - Add `type: "module"`.
  - Add dependencies: `effect: "catalog:"`, `@effect/platform-node: "catalog:"`.
  - Add devDependencies: `@effect/vitest: "catalog:"`, `@types/node: "catalog:"`.
  - Scripts:
    - `dev`: `node --watch src/main.ts`
    - `start`: `node src/main.ts`
    - `typecheck`: `tsc --noEmit --emitDeclarationOnly false`
    - `test`: `vitest run`
- Root `pnpm-workspace.yaml` catalog:
  - Add `effect: "4.2.2"`, `@effect/platform-node: "4.2.2"`, `@effect/vitest: "4.2.2"`.
  - Reuse existing `@types/node` and `vitest` entries unchanged.
- Run `pnpm install` from repo root and update `pnpm-lock.yaml`.

### 2. Add TypeScript config

- Add `apps/server/tsconfig.json` extending `../../tsconfig.base.json` with:
  - `types: ["@types/node"]`, `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `lib: ["es2022"]`.
  - `noEmit: true`, `rewriteRelativeImportExtensions: true`.
  - Preserve repo strict flags (`strict`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `allowImportingTsExtensions`).
  - Exclude `node_modules`.

### 3. Implement health API, handlers, and server entrypoint

- Define API in `apps/server/src/api.ts`:
  - `SystemApi` group with top-level `health` endpoint: `GET /health`, success schema `Schema.Struct({ status: Schema.Literal("ok") })`.
  - Export `Api = HttpApi.make("api").add(SystemApi)`.
- Define handlers and server wiring in `apps/server/src/server.ts`:
  - `SystemLive`: `HttpApiBuilder.group(Api, "system", ...)` returning `{ status: "ok" as const }`.
  - `ApiLive`: `HttpApiBuilder.layer(Api)` with `SystemLive` provided. Do not add OpenAPI/Scalar routes yet.
  - Read `PORT` via Effect `Config`, default `48456`, validated as an integer in `1..65535`; invalid values fail startup with a clear config error.
  - Build `NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })` or equivalent `layerConfig` with loopback host fixed.
  - Export server layer and `main`: `Layer.launch(ServerLive).pipe(NodeRuntime.runMain)` or equivalent Effect v4 launch pattern verified against `.opencode/references/effect`.
- Add `apps/server/src/main.ts` as the runnable entrypoint invoking `main`.
- Use explicit `.ts` relative imports and Effect v4 APIs matching `.opencode/references/effect`.

### 4. Add in-process health test

- Add `apps/server/test/health.test.ts` using `@effect/vitest` `layer` with system handler layer plus `HttpServer.layerServices`.
- Use `HttpApiTest.groups(Api, ["system"])` and call the typed `health` endpoint; assert result deep-equals `{ status: "ok" }`.
- Do not bind a port or spawn the server process in the test.

### 5. Validation gates

Run from repo root:

```bash
pnpm install
pnpm --filter @opencode-bazook/server run typecheck
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
```

Also smoke-test the runnable server:

- Start `pnpm --filter @opencode-bazook/server run start` (or `dev`), request `http://127.0.0.1:48456/health`, confirm HTTP `200` body `{ "status": "ok" }`, and stop the process.
- Confirm invalid `PORT` fails fast and does not listen.
- Confirm server binds loopback only and default port is `48456`.
- Confirm `apps/server/package.json` has no `bin`, publish metadata, or `0.0.0.0` bind; no infra/frontend files changed.

## Expected Files

New:

- `docs/plans/server-scaffold.md` (this plan)
- `apps/server/tsconfig.json`
- `apps/server/src/api.ts`
- `apps/server/src/server.ts`
- `apps/server/src/main.ts`
- `apps/server/test/health.test.ts`
- `apps/server/test/port.test.ts`

Modified:

- `apps/server/package.json`
- `pnpm-workspace.yaml` (Effect catalog entries)
- `pnpm-lock.yaml`
- `.gitignore` (excludes local `.opencode/references/` checkout)
- `vitest.config.ts` (excludes local `.opencode/references/` tests)
- `GLOSSARY.md` (Local connector term, already added)

## Out of Scope / Deferred

These deferred items were out of scope for the initial scaffold pass; the auth, consent, startup output, Origin/Host, CORS/PNA, and CSP decisions are now recorded in [ADR 0003](../adr/0003-local-connector-auth.md) and the [recommendation](local-connector-transport-recommendation.md).

- `bin` field, npx CLI entrypoint, consent prompts, startup output, publishing metadata
- Auth token generation/validation, Origin/Host enforcement, CORS/PNA headers, CSP
- AWS/CDK proxy endpoints and credentials
- OpenAPI/Scalar docs routes
- Frontend connection logic and Vite dev proxy
- Deployment, Caddy/Tailscale routing, or infra changes
- Additional readiness/dependency checks or endpoints
