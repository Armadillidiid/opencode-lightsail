# Local connector code review — branch `feat/scaffold-server`

Fixed point: `main` (resolved `13e1ec8`). Diff: `git diff main...HEAD` (63 files, +6282/-13). Commits reviewed: `4f51a1c..eac51f5` (14 commits). Untracked `.scratch` specs are used as spec sources only; committed diff reviewed.

## Standards

### STD-1 — Repository-layout docs are stale after adding shared packages (documented standard)

- **Evidence:** `docs/architecture.md:16` still says `- `packages/*`: workspace pattern ready for future shared packages.` and `README.md:33-35` still says `*/ reserved for future shared packages`.
- The diff adds real shared packages at `packages/contracts/` and `packages/client-runtime/`; `docs/runbook.md:7` was updated to say `packages/* holds shared workspace packages`, but the architecture doc and README were not.
- **Why it matters:** `docs/architecture.md` is a standards source and now contradicts the repository layout it documents.

### STD-2 — New Effect service methods and workflows do not use `Effect.fn` (documented standard)

- **Standard:** `.opencode/skills/effect/SKILL.md:23`: “Use `Effect.fn("Name")` or `Effect.fnUntraced(...)` for named effects when adding reusable service methods or important workflows.”
- **Evidence:** `packages/client-runtime/src/connector/connection.ts:260-290` defines reusable methods `connect`, `load`, `connectFromFragment`, and `disconnect` as anonymous `Effect.gen` closures; `apps/server/src/auth/middleware.ts:13`, `apps/server/src/config.ts:107`, and `apps/server/src/cli.ts:108-121` also introduce new Effect workflows/layers without `Effect.fn` naming. No `Effect.fn` appears in the new source.
- **Fix:** wrap named service methods and important workflows with `Effect.fn("...")` (or `Effect.fnUntraced`), keeping the existing behavior.

### STD-3 — Speculative generality: dead server launch path and unused default constant (smell, judgement call)

- **Evidence:** `apps/server/src/server.ts:98-119` exports `RuntimeLive` and `main`; nothing calls them. `apps/server/src/main.ts:2-6` calls `runCli`, and `apps/server/src/cli.ts:21,152-159` uses `makeServerRuntimeLive`. `packages/client-runtime/src/connector/credentials.ts:3` exports `DefaultConnectorPort = 48456`, which has no production or test reference.
- **Smell:** possible **Speculative Generality** (legacy scaffold launch path retained after CLI took over).
- **Fix:** delete the dead `RuntimeLive`/`main` exports and unused `DefaultConnectorPort`, or wire them deliberately to one entrypoint.

### STD-4 — Duplicated connector configuration constants across packages (smell, judgement call)

- **Evidence:** dev origin list duplicated at `apps/server/src/config.ts:19-22` and `apps/web/src/lib/security-headers.ts:16-19`; default port `48456` duplicated at `apps/server/src/config.ts:7` and `packages/client-runtime/src/connector/credentials.ts:3`; loopback base URL logic exists at `packages/client-runtime/src/connector/credentials.ts:33-36`, but `apps/web/src/features/connector/ConnectorConnectPage.tsx:75,171,201` hardcodes `http://127.0.0.1` strings instead of using it.
- **Smell:** possible **Duplicated Code** / **Data Clumps**; these values can drift between server allowlists, web CSP, and UI copy.
- **Fix:** expose the shared connector host/port/web-origin/dev-origin constants from one package and import them from both apps.

### STD-5 — CLI mixes ad hoc promises and Node process/stream APIs into Effect code (documented guideline, judgement call)

- **Standard:** `.opencode/skills/effect/SKILL.md:26`: “In Effect service code, prefer Effect-aware platform abstractions and dependencies over ad hoc promises where the surrounding code already does so.”
- **Evidence:** `apps/server/src/cli.ts:89-106` wraps `node:child_process` spawn in a manual Promise for `openInBrowser`; `apps/server/src/cli.ts:161-242` is an async Promise-based orchestration layer around Effect `runPromise`; `apps/server/src/auth/consent.ts:35-59` wraps `node:readline` in a Promise and writes directly to Node streams.
- **Nuance:** the guideline says “where the surrounding code already does so”; the CLI is a new boundary, so this is a judgement call rather than a clear break. It still adds a second async/error model beside the Effect runtime.
- **Fix:** either move I/O to Effect platform services (Command/Terminal/FileSystem) or document the CLI boundary intentionally and keep it isolated from Effect service code.

### STD-6 — Glossary vocabulary drift for “hosted frontend” (documented standard, judgement call)

- **Standard:** `docs/agents/domain.md:43`: “...use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.” `GLOSSARY.md:101` uses **hosted frontend**.
- **Evidence:** new user-facing copy says `hosted web frontend` (`apps/server/src/auth/consent.ts:11`) and `hosted web app` (`apps/web/src/features/connector/ConnectorConnectPage.tsx:140`); ADR 0003 consistently says `hosted frontend`.
- **Fix:** use `hosted frontend` consistently in code comments, prompts, and UI copy.

## Spec

### SPEC-1 — Configured web origin and dev defaults are not documented (partial)

- **Spec:** `.scratch/local-connector-transport/issues/04-cli-consent-and-fragment-handoff.md:14`: “Configured web origin is used for the handoff URL and remains explicit/configurable with documented dev defaults.”
- **Spec context:** ADR 0003 lines 68, 111, and 122 require an explicit hosted frontend origin configuration input and call dev origins explicit configuration as well.
- **Evidence:** `apps/server/src/config.ts:10-13` defines `CONNECTOR_WEB_ORIGIN` and defaults to `http://localhost:3000`, but the variable name and default are documented only in source comments/error text. Neither `README.md`, `docs/adr/0003-local-connector-auth.md`, `docs/runbook.md`, nor `apps/server/src/cli.ts:32-35` usage text names `CONNECTOR_WEB_ORIGIN` or the dev-origin defaults.
- **Impact:** operators cannot discover how to configure the production origin used for Origin allowlisting, CORS, and the handoff URL; misconfiguration fails at runtime with only a ConfigError.
- **Fix:** document `CONNECTOR_WEB_ORIGIN`, the default dev origin, and any dev-origin configuration in README/runbook/CLI usage.

### SPEC-2 — Web connector orchestration has no automated coverage (partial)

- **Spec:** `.scratch/local-connector-transport/issues/06-web-connect-flow-and-csp.md:14`: “...any new web-facing logic has automated tests or is covered through client-runtime tests.”
- **Evidence:** `apps/web/src/lib/connector.ts:53-180` adds new orchestration logic: fragment-vs-session precedence in `initializeConnector`, 401 credential clearing via `connection.disconnect()` in `validateCredentials`, state transitions, and the retry/check/disconnect atoms. The only new web tests are `apps/web/src/features/connector/model.test.ts` (pure mapping functions) and `apps/web/src/lib/security-headers.test.ts`. No test imports `apps/web/src/lib/connector.ts`, `use-connector.ts`, or `ConnectorConnectPage.tsx`, and the client-runtime tests cover only lower-level connection/storage/http primitives.
- **Impact:** the page-level connect flow (fragment stripped before request, stored-session fallback, 401 clearing, disconnect clearing UI state) can regress without a failing test.
- **Fix:** add Atom/runtime-level tests for `initializeConnector`, retry/check/disconnect and credential-clearing behavior, or extract the orchestration into a pure testable function covered by client-runtime tests.

### SPEC-3 — Fragment parser accepts reversed parameter order despite “only” contract (partial/low)

- **Spec:** `.scratch/local-connector-transport/issues/05-client-runtime-transport.md:12`: “Fragment parser accepts only `#token=...&port=...`, validates port `1..65535`, strips the fragment before any network call, and rejects malformed input without leaking the token.”
- **Evidence:** `packages/client-runtime/src/connector/connection.ts:102-144` splits on `&` and accepts keys in any order; `packages/client-runtime/test/connection.test.ts:87-90` explicitly asserts `#port=<port>&token=<token>` succeeds.
- **Impact:** behavior is more permissive than the stated format; it does not weaken token handling, but it makes the parser contract wider than specified and the test locks in the leniency.
- **Fix:** either require token-first ordering (reject reversed order) or update the issue/ADR wording if order insensitivity is intended.

### SPEC-4 — Dev origins are hardcoded, not configuration input (partial)

- **Spec:** `.scratch/local-connector-transport/issues/03-browser-host-origin-cors-pna-gates.md:9`: “Explicit configuration supplies ... an explicit Origin allowlist (configurable hosted production origin plus explicit dev origins)”; ADR 0003 line 122: “Local dev origins are explicit configuration as well.”
- **Evidence:** `apps/server/src/config.ts:19-22` hardcodes `DevWebOrigins` and `apps/server/src/config.ts:110` always installs that literal into `allowedOrigins`. Only `CONNECTOR_WEB_ORIGIN` is environment-configurable; there is no configuration path for dev origins (or to omit them in production). The web CSP separately hardcodes the same two origins at `apps/web/src/lib/security-headers.ts:16-19`.
- **Impact:** a deployment cannot change or disable dev-origin trust without editing source, which conflicts with “explicit configuration” and means production allowlists always include dev origins.
- **Fix:** make dev origins configurable (or environment-gated) and feed the same explicit list into the server Origin allowlist and web CSP.

### SPEC-5 — Handoff and `--open` run before the listener is started (partial; user-visible race)

- **Spec:** `.scratch/local-connector-transport/issues/08-clack-prompt-published-bin.md:12`: “...no "ready" claim before the listener actually binds.” Issue 04 line 3 also requires starting the listener only after consent.
- **Evidence:** `apps/server/src/cli.ts:218-240` writes the `Connect URL`/token to stdout and (when `--open`) calls `await openUrl(config.webOrigin)` before `await startServer({ token, config, env })`. The packed-bin smoke test acknowledges the race at `apps/server/scripts/smoke-packed-bin.ts:158`: “Listener may still be binding right after the handoff is printed.”
- **Impact:** `--open` can launch the hosted page before the loopback listener exists, producing a spurious “Connector not running” state on first load; any consumer of stdout can also connect before bind. It is not a token-leak issue, but the handoff is advertised before the service is ready.
- **Fix:** start the server and wait for a bind/ready signal before printing the handoff or invoking `openUrl`, or gate `openUrl`/stdout until the listener reports listening.

**Summary:** Standards: 6 findings (worst: STD-1 stale repository-layout docs in `docs/architecture.md` and `README.md`); Spec: 5 findings (worst: SPEC-1 undocumented `CONNECTOR_WEB_ORIGIN`/dev-origin configuration, with SPEC-2 web connector orchestration untested as a close second).
