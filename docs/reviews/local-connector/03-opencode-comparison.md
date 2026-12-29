# Local connector vs OpenCode engineering standards

Review date: 2026-12-28
Branch: `feat/scaffold-server` vs `main` (63 files, +6282/-13)
Reference repo: `/home/emmanuel/ghq/github.com/anomalyco/opencode` (read-only, not modified)
Our repo: `/home/emmanuel/ghq/github.com/Armadillidiid/opencode-lightsail`

Unless stated otherwise, all reference paths below are relative to the OpenCode repo root and all
`our` paths are relative to this repo root. Every cited path and line range was checked with
`nl -ba` against the working trees on the review date.

## Scope and method

Compared the branch's server/HTTP/security/auth, contracts, browser client runtime, web `/connect`
flow and CSP, CLI/consent/packaging, configuration, tests, and docs against the OpenCode reference's
server middleware, Effect v4 HTTP contracts, client runtime, browser boot token flow, CLI build/pack
and smoke conventions, logging/redaction, package boundaries, and docs.

The reference is a much larger Bun-based monorepo with Basic auth, session cookies, file tickets,
WebSocket/RPC traffic, and a Rust/WASM web UI. We only recommend patterns that fit our constraints:
pnpm + Node 24, Effect `4.2.2`, a single-user loopback Local connector, a bearer token delivered in
a URL fragment, and the decisions accepted in `docs/adr/0003-local-connector-auth.md`. Patterns that
do not fit are listed under "Aligned patterns and intentional divergences" instead of being copied.

## Summary

| #   | Category                     | Finding                                                                                         | Verdict         | Priority |
| --- | ---------------------------- | ----------------------------------------------------------------------------------------------- | --------------- | -------- |
| 1   | CLI startup / stdio contract | Bind and start the server before printing the token handoff; keep fatal errors on stderr        | Adapt           | P1       |
| 2   | Browser connection/storage   | Do not persist an unverified fragment token before `describe` succeeds                          | Adapt           | P2       |
| 3   | Client transport errors      | Normalize timeout errors after the timeout boundary, not through a catch that reclassifies them | Adopt           | P2       |
| 4   | Server error handling        | Add global defect and schema-error responses with typed JSON and error refs                     | Adapt           | P2       |
| 5   | Server logging/redaction     | Add error-response request logging with URL redaction, or correct ADR 0003                      | Adapt           | P2       |
| 6   | Package boundaries           | Enforce import/dependency direction with boundary tests                                         | Adapt           | P2       |
| 7   | Package publishing           | Emit declarations/types or remove the untyped `.` export                                        | Adapt           | P2       |
| 8   | CLI UX                       | Provide `--help`/`--version` through Effect CLI or equivalent parsing                           | Adopt/adapt     | P2       |
| 9   | Web headers                  | Wire production CSP/security headers into the actual host and test real HTTP responses          | Adapt           | P2       |
| 10  | Contracts                    | Use same-name schema interfaces and stable schema identifiers; drop `*Type` aliases             | Adopt           | P3       |
| 11  | Config/env                   | Keep all env provider construction in one config module                                         | Adapt           | P3       |
| 12  | Storage parsing              | Decode stored JSON with Effect Schema helpers instead of manual `JSON.parse`                    | Adopt           | P3       |
| 13  | Build metadata/verification  | Single-source version and externals; wire packed-bin smoke into root/CI                         | Adapt           | P3       |
| 14  | Docs                         | Document the new shared packages and dependency direction in README/architecture                | Adapt           | P3       |
| 15  | HTTP hardening               | Added Sec-Fetch/pre-router checks when mutating Deployment endpoints arrived                    | Adapt (applied) | P3       |

---

## 1. CLI startup ordering and fatal-error stream contract

**Category:** CLI startup / stdout-stderr contract / error handling. **Priority: P1.**

**What OpenCode does**

- Starts and binds the server before reporting readiness. `packages/cli/src/server-process.ts:182-214`
  launches the server, handles `EADDRINUSE` with an ownership/remedy message, and only then prints
  the listening URL and (foreground-only) password at `packages/cli/src/server-process.ts:236-238`.
- Keeps fatal errors off stdout. Effect's default `runMain` reporter logs fatal causes to stdout, so
  `packages/cli/src/index.ts:178-190` passes `disableErrorReporting: true` and explicitly writes
  `Cause.pretty(cause)` to stderr when an error was not already reported; startup logs and fatal
  causes are also annotated/logged via Effect at `packages/cli/src/index.ts:141-155`.

**What our branch does**

- `apps/server/src/cli.ts:218-240` generates the token and writes the two-line handoff (including the
  token) to stdout at line 220 before calling `startServer` at line 240. The smoke script even
  documents that the listener may still be binding after handoff: `apps/server/scripts/smoke-packed-bin.ts:158`.
- `defaultStartServer` in `apps/server/src/cli.ts:152-159` uses `NodeRuntime.runMain` without
  disabling default error reporting. A bind failure (for example `EADDRINUSE`) can therefore print
  the fatal cause to stdout, corrupting the "stdout is exactly two handoff lines" contract, and the
  operator sees a connect URL for a server that never bound.

**Verdict:** Adapt.

**Rationale:** Our stdout contract is stricter than OpenCode's, so the reference's explicit
stderr-only fatal path is especially relevant. Binding before printing readiness also matches the
reference and removes the smoke test's readiness race.

**Recommended change**

- Restructure `runCli`/`startServer` so the server layer binds and is ready before the handoff is
  written. Return readiness (or expose the bound address/lifecycle callback) from the start step;
  keep the token in memory until then.
- Report bind failures (including `EADDRINUSE`) as a clear stderr message and non-zero exit without
  writing the handoff or a browser tab. Code 0 stays for consent decline.
- In `defaultStartServer`, mirror `packages/cli/src/index.ts:178-190`: use
  `NodeRuntime.runMain({ disableErrorReporting: true })` and write unreported causes to stderr
  (or `Effect.tapCause` writing `Cause.pretty` to stderr).
- Add a test that occupies a port, runs the CLI on it, and asserts stdout has no handoff lines and
  stderr contains the bind error.

## 2. Persist only verified browser credentials

**Category:** Browser connection state / credential storage. **Priority: P2.**

**What OpenCode does**

- Uses an explicit `none | candidate | verified` state machine in
  `packages/desktop/apps/web/boot.js:525-575`. URL/pair candidates stay in memory until the server
  confirms success (`:535-547` persist only on `confirmed`); a rejected candidate was never written
  to storage and preserves any previously verified saved sign-in (`:561-567`).
- Strips URL credentials before any storage/theme/network work at
  `packages/desktop/apps/web/boot.js:100-132`, and guards storage access with in-memory fallback at
  `:157-180`.

**What our branch does**

- Fragment stripping before network calls is already aligned: `packages/client-runtime/src/connector/connection.ts:200-224`.
  Storage access catches blocked/quota errors and falls back to memory in
  `packages/client-runtime/src/connector/storage.ts:90-143`, matching the reference's guarded storage.
- However `ConnectorConnection.connect` saves to storage and sets connected state immediately at
  `packages/client-runtime/src/connector/connection.ts:260-265`. The web initializer calls
  `connectFromFragment()` at `apps/web/src/lib/connector.ts:84` and only validates afterwards at
  `apps/web/src/lib/connector.ts:108-112`. On an unreachable/protocol failure the unverified token
  remains in `sessionStorage` (clear only happens for `ConnectorUnauthorized` via
  `apps/web/src/features/connector/model.ts:82-86` and `apps/web/src/lib/connector.ts:72-74`);
  a failed candidate can also overwrite a previously stored session token.

**Verdict:** Adapt.

**Rationale:** Same trust boundary as OpenCode's browser boot flow; persisting a candidate before
server confirmation is a real state-correctness and hygiene gap without copying the reference's
password/cookie machinery.

**Recommended change**

- Make fragment parsing an in-memory candidate: validate with `describe()` first, then call
  `connector.connect(credentials)`/`storage.save` only on success (or add `commit`/`persist`
  distinct from `connect`).
- On 401, discard the candidate (and decide explicitly whether to preserve or clear the prior
  session; the reference preserves the prior verified token). On unreachable/timeout, leave storage
  untouched.
- Add `connection.test.ts`/`connector` tests proving unreachable never writes storage and a
  rejected candidate does not replace a valid saved connection.

## 3. Client timeout error classification

**Category:** Client transport / typed error normalization. **Priority: P2.**

**What OpenCode does**

- Effect client maps only transport/schema/stream errors to its `ClientError` wrapper and preserves
  declared errors untouched: `packages/client/src/effect/generated/client.ts:404-407`.
- The promise client normalizes fetch failures, declared status bodies, unexpected statuses, and
  content/JSON decode errors into typed `ClientError` reasons:
  `packages/client/src/promise/generated/client.ts:466-481` and `:3479-3511`.
- Where OpenCode uses `Effect.timeoutOrElse` for a user-facing timeout, it maps directly to the
  intended failure message without a second generic catch (for example
  `packages/cli/src/commands/handlers/pair.ts:140-155`).

**What our branch does**

- `packages/client-runtime/src/connector/http.ts:83-133` recognizes `ConnectorUnauthorized`,
  `ConnectorForbidden`, `HttpClientError`, and `SchemaError`, then falls back to
  `ConnectorProtocolError`. It does not recognize an already-typed `ConnectorTimeout`.
- `run` at `packages/client-runtime/src/connector/http.ts:194-205` applies
  `Effect.timeoutOrElse(..., () => Effect.fail(timeoutError()))` and then `Effect.catch(classifyError)`.
  When the outer timeout fires, `classifyError` receives `ConnectorTimeout` and converts it to
  `ConnectorProtocolError`. Timeout is also applied twice: `HttpClient.timeout` at `:190-192`
  and `Effect.timeoutOrElse` at `:200-203`.
- The timeout test at `packages/client-runtime/test/http.test.ts:276-304` passes only because the
  inner `HttpClient.timeout` aborts the mock fetch first; a fetch that ignores abort or a race can
  return the wrong error.

**Verdict:** Adopt.

**Rationale:** Typed errors are the contract with the UI; a timeout must map deterministically to
`ConnectorTimeout` so `describeConnectorFailure` reports "timed out" rather than "unexpected
response".

**Recommended change**

- In `classifyError`, return the error unchanged when it is already one of
  `ConnectorTimeout`/`ConnectorUnreachable`/`ConnectorProtocolError` (or apply `catch` before
  `timeoutOrElse`).
- Use one timeout boundary instead of two; keep the `ConnectorTimeout` mapping in one place.
- Add a test with a fetch that ignores `AbortSignal` (or a shorter outer timeout) asserting
  `ConnectorTimeout`.

## 4. Global defect and schema-error responses

**Category:** Server HTTP error handling / middleware. **Priority: P2.**

**What OpenCode does**

- Registers a global defect middleware `packages/server/src/middleware/defect-response.ts:8-39`:
  only replaces Effect's empty 500, generates `ref = err_<8hex>`, logs the cause with a redacted
  route URL (`:20-24`), and returns a typed JSON body (`UnknownError` from
  `packages/protocol/src/errors.ts:74-81`) with the ref and an actionable or generic message.
- Registers a schema-error transform `packages/server/src/middleware/schema-error.ts:8-48`: request
  decode failures become typed 400 `InvalidRequestError` with a truncated reason; response encode
  failures become a logged ref plus JSON 500 without leaking details.
- Tests exercise real 500 bodies, refs, unknown-route 404 preservation, and log redaction in
  `packages/server/test/defect-response.test.ts:49-104`.

**What our branch does**

- `apps/server/src/server.ts:56-75` composes only the API handlers and security middleware; there
  is no global defect or schema-error middleware.
- `packages/contracts/src/auth.ts:4-18` defines only the 401 and 403 errors; there is no typed 500
  error shape carrying a ref.
- Current routes are GET-only and unlikely to defect, but the next AWS proxy endpoints will accept
  request bodies and perform effectful work; Effect's default defect response is not a stable JSON
  contract and has no ref for log correlation.

**Verdict:** Adapt.

**Rationale:** The reference pattern is small (one global middleware plus one API middleware) and
fits our Effect v4 `HttpApi` stack without porting OpenCode's protocol surface.

**Recommended change**

- Add a tagged internal error type (for example `ConnectorInternalError` with `message` and
  `ref`) to contracts or local server types with `httpApiStatus: 500`.
- Add a global `HttpRouter.middleware(..., { global: true })` adapted from
  `defect-response.ts:8-39` that catches only empty 500s, logs the cause with `ref` and a redacted
  route, and returns JSON with the typed error.
- Add an `HttpApiMiddleware.layerSchemaErrorTransform` adapted from
  `schema-error.ts:8-48` truncating reasons and avoiding response-encoding leakage.
- Add tests modeled on `packages/server/test/defect-response.test.ts:49-104` and
  `schema-error.test.ts` in `apps/server/test/`.

## 5. Error-response logging and URL redaction; ADR promise

**Category:** Logging / secret redaction / observability. **Priority: P2.**

**What OpenCode does**

- Wraps the app in an error-only request logger: `packages/server/src/process.ts:50-56` uses
  `HttpMiddleware.logger` with logging disabled for `status < 400`, and passes it to the server at
  `:164`.
- Extends Effect's redacted URL query names in `packages/server/src/request-tracing.ts:8-16` and
  installs them for both the process server and built route context at
  `packages/server/src/process.ts:166-170` and `packages/server/src/routes.ts:284-285`.
- Redacts logged route URLs in defect logs (`packages/server/src/middleware/defect-response.ts:21-24`)
  and tests the redaction through a captured Effect logger
  (`packages/server/test/defect-response.test.ts:86-104`).
- CLI-side secret handling avoids logging secret values: startup args are redacted at
  `packages/cli/src/index.ts:47-52`, and debug config redacts secret-looking keys/headers/URL
  credentials at `packages/cli/src/commands/handlers/debug/redact.ts:1-19`.

**What our branch does**

- ADR 0003 specifies the middleware order as "Request logging with redacted `Authorization` →
  Host/Origin gate → CORS/preflight/PNA headers → route handlers → bearer auth" at
  `docs/adr/0003-local-connector-auth.md:60`.
- `apps/server/src/http/security.ts:60-112` implements Host/Origin gate, CORS/PNA, and PNA pre-response
  header, but no request logging middleware; `apps/server/src/server.ts:75` merges only API and
  security layers.
- Tests assert tokens are not echoed in errors (`apps/server/test/auth.test.ts:52-59,122-146`,
  `packages/client-runtime/test/http.test.ts:159-357`), which is good, but no server-side log capture
  test exists and no `UrlParams.CurrentRedactedNames` configuration exists.
- Our token is in the `Authorization` header (not a query), so current request logging does not leak
  it by default; the mismatch is the undocumented missing logger and future query parameters.

**Verdict:** Adapt.

**Rationale:** Either implement the ADR's logging step with redaction or update the ADR. The reference
shows a low-risk pattern: log failed requests only, configure URL redaction, and test captured
annotations. Note: OpenCode logs at error level for `status >= 400`; it does not log headers.

**Recommended change**

- Add an error-response logger middleware equivalent to `process.ts:50-56` (or a structured Effect
  `logWarning`/`logError` with method, redacted path, status).
- Provide default redacted params plus any future credential query names through
  `UrlParams.CurrentRedactedNames`; never include raw headers/cookies in log annotations.
- Add a log-capture test similar to `packages/server/test/defect-response.test.ts:86-104` proving an
  `Authorization: Bearer <token>` value and query token never appear in logs.
- Update `docs/adr/0003-local-connector-auth.md:60` if the final middleware order differs.

## 6. Import/dependency boundary enforcement

**Category:** Monorepo package boundaries. **Priority: P2.**

**What OpenCode does**

- Documents dependency direction in `AGENTS.md:4`: Schema to Core/Protocol to Server; client
  runtime may depend on Schema/Protocol but never Core or Server; `sdk` composes all.
- Repeats the package boundary in `packages/schema/AGENTS.md:5-10`.
- Enforces boundaries with tests: `packages/client/test/import-boundaries.test.ts:13-49` bundles
  public client entrypoints and inspects the graph; `packages/cli/test/import-boundaries.test.ts:7-77`
  scans sources for forbidden package imports and checks intentional entrypoints.

**What our branch does**

- Manifests currently reflect a clean direction: `packages/contracts/package.json:12-14` only
  depends on `effect`; `packages/client-runtime/package.json:13-16` depends on
  `@opencode-bazook/contracts` and `effect`; `apps/server/package.json:33-43` has runtime
  dependencies plus the contracts dev dependency used for bundling; `apps/web/package.json` depends
  on client-runtime.
- No test prevents future drift such as `contracts` importing server, `client-runtime` importing
  `apps/server`, or web importing server-local modules. The packed-bin smoke test verifies contracts
  are bundled at `apps/server/scripts/smoke-packed-bin.ts:272-282`, not source boundaries.

**Verdict:** Adapt.

**Rationale:** Our repo has fewer packages than OpenCode, so we do not need Bun's bundler metafile
test; a simple Node/Vitest static import and dependency-direction check fits our pnpm workspace.

**Recommended change**

- Add a boundary test under `packages/contracts/test/` or root test that scans `src` imports:
  - `packages/contracts/src` imports only `effect` and local files.
  - `packages/client-runtime/src` imports only `effect`, `@opencode-bazook/contracts`, and local
    files (never `apps/server`, `apps/web`, or Node-server-only modules).
  - `apps/web/src` does not import `apps/server`.
  - `apps/server/src` does not import `apps/web` or `packages/client-runtime`.
- Also assert package.json dependencies match allowed direction (like `cliBoundary` source scan at
  `packages/cli/test/import-boundaries.test.ts:7-26`).
- Document the direction in the repo layout docs (see finding 14).

## 7. Published package declarations and types export

**Category:** Packaging/publishing conventions. **Priority: P2.**

**What OpenCode does**

- Builds declarations with `tsc -p tsconfig.build.json` before bundling:
  `packages/server/script/build.ts:10-11`; `packages/server/tsconfig.build.json:7-12` sets
  `declaration`/`emitDeclarationOnly`/`outDir`.
- Rewrites package exports to `{ types: "...d.ts", import: "...js" }` at pack time, with `types`
  first: `packages/script/src/pack.ts:39-47`.
- Publishes server exports and files deliberately: `packages/server/package.json:15-29` has
  `files: ["dist"]`, `publishConfig.access: public`, and an exports map.

**What our branch does**

- `apps/server/package.json:18-20` exports `".": "./dist/index.mjs"` with no `types` condition.
- `apps/server/tsconfig.json` has `noEmit: true` (line 11), and `apps/server/vite.build.config.ts:17-38`
  only emits JS bundles; no declarations are produced or packed. `dist/index.mjs` exposes
  `src/cli.ts` exports.
- The smoke script checks metadata/bin/shebang/bundling at
  `apps/server/scripts/smoke-packed-bin.ts:224-282`, but not type declarations.

**Verdict:** Adapt.

**Rationale:** A public npm package exporting `.` without declarations is an accidental untyped API
surface. If the package is CLI-only, remove the export; otherwise follow OpenCode's declaration
emit plus `types` condition.

**Recommended change**

- Decide whether `dist/index.mjs` is a supported programmatic entrypoint. If not, remove the
  `exports` field (bin-only package).
- If it is supported, add a declaration-only build (a tsconfig build config with `declaration`,
  `emitDeclarationOnly`, `outDir: "dist"`) and set `exports["."] = { types: "./dist/...d.ts",
  import: "./dist/index.mjs" }` (types first). Extend `smoke-packed-bin.ts` to assert the types
  file exists and the export map declares it.

## 8. CLI help, version, and argument parsing

**Category:** CLI UX / argument parsing. **Priority: P2.**

**What OpenCode does**

- Defines flags and descriptions through Effect CLI `Flag`/`Argument` in
  `packages/cli/src/commands/commands.ts:8-27,73-93` and a small `Spec.make` wrapper in
  `packages/cli/src/framework/spec.ts:27-62`.
- Runs `Command.run(..., options)` with version/help support in
  `packages/cli/src/framework/runtime.ts:84-90`.
- Tests help documents `--yes` and exact failure output in
  `packages/cli/test/pair-remote-consent.test.ts:94-123`; build smoke runs `--version` and `--help`
  in `packages/cli/script/build-node.ts:114-119,233-241`; port flag validation is tested through
  Effect CLI at `packages/cli/test/serve-port.test.ts:7-36`.

**What our branch does**

- `apps/server/src/cli.ts:41-59` hand-parses only `--yes` and `--open`; `cliUsage` is embedded at
  `:32-35`. There is no `--help` or `--version` handling in `cli.ts` or
  `apps/server/src/main.ts:1-7`.
- Invoking `opencode-bazook-connector --help` currently returns exit code 2 with
  "Unknown argument: --help" on stderr (same path as `--bogus` tested at
  `apps/server/test/cli.test.ts:419-428`). Unknown-argument strictness itself is good.

**Verdict:** Adopt/adapt.

**Rationale:** Effect `4.2.2` is already a dependency and exposes `effect/cli` (verified in the
installed package), matching the repo's Effect house style. For two flags, a minimal `--help`/
`--version` implementation is acceptable if full Effect CLI is more ceremony than wanted, but a
published CLI should not reject `--help`.

**Recommended change**

- Either migrate argument parsing to Effect CLI `Command`/`Flag` (modeled on
  `packages/cli/src/commands/commands.ts:8-27`), or add explicit `--help` and `--version` flags
  that print usage/version to stdout and exit 0, while preserving strict exit 2 for unknown args.
- Source the version from `package.json` (see finding 13).
- Extend `smoke-packed-bin.ts` to run `--version` and `--help` like
  `packages/cli/script/build-node.ts:114-119`, and add CLI tests asserting help documents `--yes`
  and `--open`.

## 9. Production web security headers and HTTP-level tests

**Category:** Frontend security headers / production serving. **Priority: P2 (P1 before any public web deploy).**

**What OpenCode does**

- Serves the web shell through `packages/cli/src/services/web-ui.ts`: every UI response gets
  `content-type`, `cache-control`, ETag, `content-security-policy`, `x-content-type-options: nosniff`
  at `:66-77`; CSP is built in `:176-189` (including hashing an allowed inline script).
- Tests actual HTTP responses from the served handler for CSP directives, 304s, and fallback assets
  in `packages/cli/test/web-ui.test.ts:249-291`.
- Download responses have their own restrictive CSP and nosniff in
  `packages/server/src/content-headers.ts:5-22`.

**What our branch does**

- `apps/web/src/lib/security-headers.ts:26-55` defines the production/dev CSP and headers with a
  strict loopback-only `connect-src` and frame/object/base/form restrictions — good directives and a
  single source of truth.
- `apps/web/vite.config.ts:18-25` applies development headers to Vite dev and production headers to
  Vite preview only, with a comment saying production hosting must apply the same headers. No
  hosting config in this repo does so; `apps/web/src/lib/security-headers.test.ts:14-55` only tests
  the string builder, not an HTTP response.
- `apps/web/index.html:10` loads a single module script; the production CSP has no `script-src`
  (falls back to `default-src 'self'`), so built assets must remain external and pass the policy.

**Verdict:** Adapt.

**Rationale:** OpenCode enforces the CSP in the process that serves the HTML and tests real HTTP
responses. Our production host is not chosen yet, but until a real served response carries these
headers, the ADR's CSP requirement is documentation only.

**Recommended change**

- Keep `createSecurityHeaders` as the source of truth, but wire it into the actual production
  hosting path when chosen (Caddy/CloudFront/static host configuration checked into infra) or add a
  build/deploy verification step that rejects a preview/deploy without these headers.
- Add a real HTTP test against Vite preview or the selected host harness asserting
  `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, and `X-Frame-Options`
  on HTML and assets.
- Verify the built HTML has no inline script/style blocked by production CSP; if an inline bootstrap
  is added later, hash it like `web-ui.ts:184-189`.

## 10. Contract schema naming and stable identifiers

**Category:** Shared Effect Schema contracts / public API. **Priority: P3.**

**What OpenCode does**

- Public `Schema.Struct` contracts use same-name interfaces plus schema values, no schema/type
  aliases: `packages/schema/AGENTS.md:58-68` and example `packages/schema/src/connection.ts:11-16,18-34`.
- Reusable exported public schemas get stable domain-qualified identifiers via
  `.annotate({ identifier: "..." })`: `packages/schema/AGENTS.md:89-90`, examples at
  `packages/schema/src/connection.ts:16,34,41,45`.
- Contract identity/identifier assertions exist in
  `packages/client/test/contract-identity.test.ts:13-39`.

**What our branch does**

- `packages/contracts/src/connectorHttp.ts:5-12` defines `Health` and `ConnectorDescriptor` as
  anonymous structs with no annotations; types are consumed via `typeof ...Type`.
- `packages/client-runtime/src/connector/http.ts:33-34` introduces aliases
  `ConnectorDescriptorType` and `ConnectorHealthType`; `apps/web/src/features/connector/model.ts:12`
  aliases again to `ConnectorDescriptor`.
- Typed errors already follow the good `Schema.TaggedError(..., { httpApiStatus })` pattern in
  `packages/contracts/src/auth.ts:4-18`.

**Verdict:** Adopt.

**Rationale:** Small contract surface now will grow; canonical types and identifiers prevent aliases
and make future OpenAPI/docs/codegen consistent with the reference.

**Recommended change**

- In `packages/contracts/src/connectorHttp.ts`, export same-name interfaces/types with the schema
  constants and annotate identifiers such as `Connector.Health` and `Connector.Descriptor`.
- Remove `ConnectorDescriptorType`/`ConnectorHealthType` and the web alias; import canonical
  `ConnectorDescriptor`/`Health` types directly.
- Add a small contract test asserting identifiers are present/stable and server/client share the same
  schema references.

## 11. Single environment/config boundary

**Category:** Config/env validation. **Priority: P3.**

**What OpenCode does**

- Centralizes every CLI environment read in one module, typed and redacted where secret:
  `packages/cli/src/env.ts:3-22` (comment `:3-5`, `Config.Redacted` at `:10-13`, child-session
  stripping at `:15-22`), tested in `packages/cli/test/env.test.ts:4-24`.
- Validates listener options once with Effect Schema (`packages/server/src/options.ts:8-73`,
  port constraints `:60-65`) and validates persisted/service config JSON with schema at
  `packages/cli/src/services/service-config.ts:16-49`.

**What our branch does**

- `apps/server/src/config.ts:35-90` validates `PORT` and `CONNECTOR_WEB_ORIGIN` at the boundary with
  clear tests (`apps/server/test/port.test.ts:31-114`, `apps/server/test/config.test.ts:31-155`);
  that part is aligned.
- `ConfigProvider.fromEnv({ env: toEnvRecord(env), preserveEmptyStrings: true })` is constructed
  independently in `apps/server/src/cli.ts:108-121` and twice in
  `apps/server/src/server.ts:94-115` (including `RuntimeConfigProvider` reading `process.env`
  directly at `:94-96`, and `makeServerRuntimeLive` defaulting `env = process.env` at `:104`).
  `apps/server/src/cli.ts:168` also reads `process.env`.

**Verdict:** Adapt.

**Rationale:** Today all copies are equivalent, but divergence in `preserveEmptyStrings` or env
filtering between CLI validation and server runtime is an easy future bug. OpenCode's single env
module is a good fit.

**Recommended change**

- Export one provider/layer factory from `config.ts` (for example `configProviderFromEnv(env)` and
  `connectorConfigLayer(env)`), and use it in both `cli.ts` and `server.ts`; remove
  `RuntimeConfigProvider` duplication.
- Keep `process.env` access only at the CLI/main boundary.
- When future AWS proxy credentials come from env, use `Config.Redacted` as in `cli/src/env.ts:10-13`
  so they cannot leak in config errors/logs.

## 12. Stored JSON decoding with Effect Schema helpers

**Category:** Effect Schema boundary parsing / house style. **Priority: P3.**

**What OpenCode does**

- Style guide prefers Effect schema JSON helpers over manual `JSON.parse`:
  `AGENTS.md:158` ("Prefer Effect schema helpers such as `Schema.UnknownFromJsonString` and
  `Schema.decodeUnknownOption` over manual `JSON.parse`...").
- Uses `Schema.decodeUnknownResult(Schema.fromJsonString(Info))` for service config at
  `packages/cli/src/services/service-config.ts:44-49` and `Schema.decodeUnknownOption` for CLI config
  at `packages/cli/src/config/config.ts:22-23,67`.
- Still wraps browser storage access in try/catch because storage can be disabled/quota-fail:
  `packages/desktop/apps/web/boot.js:157-180`.

**What our branch does**

- `packages/client-runtime/src/connector/storage.ts:60-78` manually `JSON.parse`s inside try/catch,
  then calls `Schema.decodeUnknownOption(StoredConnection)`. Storage read/write catches at `:90-143`
  are appropriate and match the reference's guarded browser storage.

**Verdict:** Adopt.

**Rationale:** Removes one manual parse/guard layer and follows the explicit repo Effect house rule
without changing browser storage error handling.

**Recommended change**

- Define a JSON schema/codec (for example `Schema.fromJsonString(StoredConnection)` or
  `Schema.UnknownFromJsonString(StoredConnection)`) and decode with
  `Schema.decodeUnknownOption`; drop the try/catch around `JSON.parse` while keeping storage
  try/catch around `getItem`/`setItem`/`removeItem`.
- Add/extend `storage.test.ts` for malformed JSON and invalid port/token (already covered at
  `:69-80`) to lock behavior after refactor.

## 13. Single-source version, build externals, and smoke wiring

**Category:** Build metadata / packaging verification. **Priority: P3.**

**What OpenCode does**

- Version is injected at build time with a local fallback rather than hand-copied in runtime code:
  `packages/cli/src/version.ts:3-8`; server reports supplied app version, e.g.
  `packages/server/src/process.ts:146` and `packages/server/src/routes.ts:235`.
- Build externalizes packages via bundler metadata (`packages: "external"` in
  `packages/server/script/build.ts:13-27`) and pack derives package versions/exports from
  `package.json` (`packages/script/src/pack.ts:28-46`; version consistency checks in
  `packages/cli/script/pack.ts:68-72`).
- Artifact verification runs inside build/pack: `verifyArtifact` is called at
  `packages/cli/script/build.ts:284` and `packages/cli/script/build-node.ts:112,162`, and CI runs
  smoke scripts after building (`.github/workflows/check-test.yml:256-264,285-294`).

**What our branch does**

- `apps/server/src/server.ts:28` hardcodes `ConnectorVersion = "0.1.0"`; package.json also has
  `"version": "0.1.0"` at `apps/server/package.json:3`, and tests assert the literal version
  (`apps/server/test/auth.test.ts:71-74`, `apps/server/test/security.test.ts:180-183`). Version
  drift on release is likely.
- `apps/server/vite.build.config.ts:5-15` hardcodes `runtimeDependencies` duplicating
  `apps/server/package.json:33-37`. A new runtime dependency would be bundled by accident unless
  the list is updated; contracts is intentionally bundled because it is a devDependency.
- `apps/server/scripts/smoke-packed-bin.ts` is a thorough packed-tarball check (metadata, shebang,
  no workspace import, bin execution, health at `:224-342`) but only wired to package script
  `test:bin` (`apps/server/package.json:31`); root `package.json:16-25` has no invocation and the
  repo has no `.github/workflows`. It also runs `npm install` from the tarball at `:292-308`,
  which requires registry access.

**Verdict:** Adapt.

**Rationale:** OpenCode treats build metadata as derived from package metadata and verifies artifacts
as part of build/CI. Our smoke check is valuable; it just needs single-source inputs and automatic
wiring.

**Recommended change**

- Inject `ConnectorVersion` from `apps/server/package.json` via Vite `define` (or read JSON at
  build/test time) and use the same value in contracts/tests.
- Derive the Vite external list from `package.json` `dependencies` keys (plus builtins) so runtime
  dependencies stay external automatically while the private contracts devDependency remains bundled;
  assert this in the smoke script.
- Add a root script/CI job for `pnpm --filter @opencode-bazook/server run test:bin`, or split fast
  artifact checks (pack/extract/scan) from the network-dependent install smoke; keep both documented.
- Add `--version`/`--help` checks to the smoke script once finding 8 is addressed.

## 14. Docs: repository layout and dependency direction

**Category:** Documentation accuracy / architecture docs. **Priority: P3.**

**What OpenCode does**

- Records dependency direction in root `AGENTS.md:4` and package-specific docs such as
  `packages/schema/AGENTS.md:5-10` (schema values vs runtime, client/server boundaries).

**What our branch does**

- Adds `packages/contracts` and `packages/client-runtime` (`packages/contracts/package.json:1-14`,
  `packages/client-runtime/package.json:1-21`), but `README.md:33-36` still says
  `packages/* reserved for future shared packages`, and `docs/architecture.md:13-16` similarly says
  `packages/*: workspace pattern ready for future shared packages`. `docs/runbook.md:7` only says
  `packages/* holds shared workspace packages`.
- `docs/adr/0003-local-connector-auth.md` and `docs/plans/local-connector-transport-recommendation.md`
  are detailed, but the top-level repo layout/architecture docs do not name the new packages or their
  allowed dependency direction.

**Verdict:** Adapt.

**Rationale:** OpenCode keeps package boundaries and purposes explicit in docs; our layout docs are
now stale relative to the branch.

**Recommended change**

- Update `README.md` repository layout and `docs/architecture.md` repository layout to list
  `packages/contracts` (shared Effect Schema/HttpApi contracts, private) and
  `packages/client-runtime` (browser-safe Effect client runtime, private), and state the dependency
  direction: contracts ← client-runtime ← web; contracts → server (bundled).
- Add a short package README or comment block if the packages grow; keep commands in runbook aligned.

## 15. HTTP hardening: Sec-Fetch-Site and raw request targets (applied)

**Category:** HTTP security defense-in-depth. **Status: applied** in the Deployment management work (`53ee5e1`) when mutating Deployment endpoints arrived.

**What OpenCode does**

- Rejects cross-site/same-site browser API requests based on `Sec-Fetch-Site`/`Sec-Fetch-Mode` and
  origin allowlist in `packages/server/src/request-site.ts:15-45`, with path normalization tests at
  `packages/server/test/request-site.test.ts:83-100`.
- Rejects malformed raw request targets (`//host`, `;`, `#`, encoded dot segments) before routing
  at `packages/server/src/process.ts:325-334`, with raw HTTP tests at
  `packages/server/test/process.test.ts:336-369`.

**What our branch does**

- `apps/server/src/http/security.ts` enforces exact loopback Host, exact Origin allowlist, CORS
  without credentials, and PNA headers only for allowed origins. It also rejects malformed raw
  request targets before routing with typed 400 `ConnectorInvalidRequest`
  (`kind: "malformed_target"`) and rejects cross-site/same-site browser navigation requests
  (`Sec-Fetch-Mode: navigate` with `Sec-Fetch-Site: cross-site` or `same-site`) with typed 403
  `ConnectorForbidden` (`reason: "request_site_not_allowed"`). Host and Origin checks run before
  raw-target validation.
- The raw-target guard rejects targets not starting with a single `/`, targets starting `//`, targets
  containing `#`, `\`, or `;`, and raw paths before `?` with empty `//`, `.`, or `..`
  segments, forbidden or control characters, invalid percent-encoding, or forbidden characters after
  up to three percent-decoding passes. Allowed-origin CORS fetches and preflights and clients without
  fetch metadata remain allowed subject to Host, Origin, raw-target, and bearer checks.
- Coverage includes `apps/server/test/security.test.ts` and raw-socket
  `apps/server/test/raw-security.test.ts` for malformed targets, Host/Origin precedence,
  request-site rejection, allowlisted CORS, and headerless clients.

**Verdict:** Adapt (applied).

**Rationale:** The deferral condition was met when POST/DELETE Deployment endpoints were added.
The request-site and raw-target checks are now enforced globally before routing with raw-socket
coverage, while bearer auth, exact Origin/Host checks, and non-browser client compatibility are
preserved.

**Recommended change**

- Keep the global raw-target and request-site rules and their raw-socket/security tests as new
  mutating or proxy endpoints are added; add browser-session credentials only with renewed
  threat-model review.

---

## Aligned patterns and intentional divergences (no change recommended)

- **Token generation and constant-time comparison.** OpenCode hashes both secrets with SHA-256 and
  uses `timingSafeEqual` at `packages/server/src/auth.ts:35-37` and wraps credentials in
  `Redacted` at `:20-28`. Our `apps/server/src/auth/token.ts:25-35,38-50` uses the same
  hash+timer-safe pattern and `Redacted`; tests cover strict Bearer parsing, timing-safe compare,
  and no token echo (`apps/server/test/token.test.ts:16-109`). Do not port OpenCode's Basic auth,
  session HMACs, file tickets, pairing codes, or cookie paths; ADR 0003 deliberately chooses one
  per-process Bearer token.
- **Origin/CORS/PNA/Host strictness.** OpenCode's `packages/server/src/cors.ts:11-33` permits any
  localhost port, same-host origins, `*.opencode.ai`, renderer/Tauri origins, and has no PNA or
  Host allowlist. Our explicit allowlist, loopback Host check, credentials omitted, and PNA-only-for-
  allowed-origin behavior in `apps/server/src/http/security.ts:20-112` are stricter and match ADR 0003. Do not relax ours toward the reference.
- **Fragment stripping and storage failure fallback.** Our browser strips the fragment before any
  network call (`packages/client-runtime/src/connector/connection.ts:200-224`) and falls back to
  memory when storage is blocked (`storage.ts:90-143`), matching OpenCode browser boot behavior
  (`packages/desktop/apps/web/boot.js:100-132,157-180`). Keep the ADR ban on `localStorage` and
  auto-reconnect; do not port OpenCode's `localStorage` sign-in or reconnect state machine
  (`boot.js:483-523`, `packages/client/src/solid/connection.ts:5-14,33-39,221-242`).
- **Contract-derived client and no codegen.** OpenCode generates Promise/Effect clients from
  canonical protocol definitions (`packages/client/script/generate.ts:61-72,128-159`) because it has
  a large API surface. Our `HttpApiClient.make(Api, ...)` in
  `packages/client-runtime/src/connector/http.ts:188-192` already derives client types from the same
  shared `Api` schemas; codegen is unnecessary for two endpoints. Keep the single canonical contract
  invariant via finding 10 rather than adding a generator.
- **CLI consent behavior.** OpenCode remembers remote-access acceptance and requires an interactive
  TTY or `--yes` (exit 1 when headless), and treats clack cancel as exit 130:
  `packages/cli/src/commands/handlers/pair.ts:76-120`, tested in
  `packages/cli/test/pair-remote-consent.test.ts:46-123`. Our ADR intentionally requires consent on
  every start with `--yes` as the only bypass and returns exit 0 on decline/cancel; piped explicit
  `yes` is intentional in `apps/server/src/auth/consent.ts:30-59,131-142`. Keep our documented
  behavior; the reference's stricter headless exit code is not a defect here.
- **Test organization and coverage.** Our tests are package-local, use `@effect/vitest` explicit
  layers, and cover the auth/security boundary, token parsing/timing, origin/Host/preflight/PNA,
  CLI consent/handoff, client error mapping, fragment parsing, and storage isolation. This matches
  the reference's boundary-focused test philosophy and its auth/CORS/request-site/defect tests
  (`packages/server/test/auth.test.ts:1-76`, `cors.test.ts`, `process.test.ts:50-115`,
  `defect-response.test.ts:49-104`). Do not add broad unit tests unrelated to boundaries; do add
  the specific error/redaction/startup tests called out above.

## Suggested order of follow-up

1. Fix finding 1 (CLI startup ordering and fatal-error stderr) and finding 2 (unverified credential
   persistence) before treating the branch as release-ready.
2. Fix finding 3 (timeout classification) and findings 4-5 (defect/schema errors, error logging and
   redaction) before adding request payloads/proxy endpoints.
3. Add boundary tests (6), package types decision (7), CLI help/version (8), and production header
   wiring (9) as the next hardening pass.
4. Finish the small consistency items: contracts schema identity (10), config/env (11), storage
   schema decode (12), version/build/smoke wiring (13), docs layout (14), and request-site
   hardening (15), applied when mutating Deployment endpoints arrived.
