# Review 04: t3code Connector-Pattern Comparison

Reviewed branch: `feat/scaffold-server` against `main` (`git diff main...HEAD`, 63 files, +6282/-13) in `/home/emmanuel/ghq/github.com/Armadillidiid/opencode-lightsail`.

Reference inspected read-only: `~/ghq/github.com/pingdotgg/t3code` at `c8092666`. In this report, reference-repo paths are prefixed with `~/ghq/github.com/pingdotgg/t3code/`; unprefixed paths are in this repo.

Scope: local connector/browser-to-localhost transport and auth, token handoff/storage/lifecycle, Origin/Host/CORS/PNA handling, server CLI lifecycle/consent/logging/secret handling, package/build/publish conventions, client runtime state/transport boundaries, error typing, tests, and security headers.

Method: read the ADR/plan first, then the full local connector diff, then the matching t3code sources/tests. Every `path:line` reference was checked against the files on disk with line numbers. t3code patterns that contradict ADR 0003 are called out explicitly in the finding and in the ADR boundary table; none of the recommendations require reopening ADR 0003.

---

## Executive summary

The branch follows t3code's strongest architectural pattern already: **Effect Schema contracts are the single source of truth**, shared by server and browser client; the browser uses `HttpApiClient` over `FetchHttpClient`; the handoff uses a URL fragment stripped before network use; the server binds loopback only; and tests exercise auth, Origin, Host, CORS, PNA, token secrecy, storage, and packed-bin behavior. For a single-user Local connector, our auth/security model is deliberately stricter than t3code's in the right places (Host allowlist, explicit Origin rejection, strict Bearer parser, no cookie session, no `localStorage`).

The meaningful gaps versus t3code are mostly **lifecycle, contract richness, and operational hardening**, not architecture:

| #   | Category                   | Finding                                                                                                                                     | Verdict                          | Priority  |
| --- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------- |
| 1   | CLI lifecycle / handoff    | Handoff token/URL is printed before the HTTP server is started or bound; startup failures bypass the CLI error path                         | Adopt lifecycle ordering (adapt) | P1 High   |
| 2   | Error typing / contracts   | Auth/forbidden errors carry only free-form `message`; client classifier will collapse future contract errors                                | Adapt                            | P2 Medium |
| 3   | Origin/Host config         | Dev origins are permanently in the production allowlist; `[::1]` Host is allowed although only `127.0.0.1` is bound                         | Adapt to ADR; keep ADR           | P2 Medium |
| 4   | Security headers           | Production CSP/security headers are declared but not delivered or verified by any production hosting artifact                               | Adapt; keep ADR CSP              | P2 Medium |
| 5   | Logging / secret handling  | No request logging with redacted `Authorization`, despite ADR's middleware order and future AWS proxy logging                               | Adapt; keep light                | P2 Medium |
| 6   | Server launch lifecycle    | Dead `RuntimeLive`/`main`/`ServerLive` exports can start the server with a generated token, bypassing consent/handoff; version is hardcoded | Adapt / remove dead path         | P2 Medium |
| 7   | Packaging / tests          | Packed-bin smoke test validates packaging and `/health` but not protected auth/Origin behavior or bind failure                              | Adapt                            | P2 Medium |
| 8   | Browser storage robustness | `browserSessionStorage()` accesses the global getter unguarded at module load; blocked storage can throw before fallback                    | Adopt t3code fallback pattern    | P2 Medium |
| 9   | Client transport boundary  | `ConnectorHttp` layer/client is rebuilt per validation; duplicate timeout; future proxy endpoints will need a reusable client               | Adapt (future)                   | P3 Low    |
| 10  | Handoff/storage edge       | Token is persisted before server validation; malformed new fragment leaves prior stored credentials intact                                  | Adapt                            | P3 Low    |

---

## Detailed findings

### 1. Startup handoff is emitted before the listener exists, and startup failures leave the CLI path

**Category:** Server CLI lifecycle / secret handling / browser handoff

**What t3code does**

- Startup output is part of the server startup lifecycle, not a pre-launch print from the CLI wrapper: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:386-395` prints the pairing URL via `Console.log` in `announceStartupPairingUrl`, and `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:698-716` runs headless output/browser-open in the startup sequence, then waits for `httpListening` at `:714-715`.
- The HTTP listener marks itself listening from the server layer at `~/ghq/github.com/pingdotgg/t3code/apps/server/src/server.ts:1137-1141`; startup readiness is a Deferred-gated state (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:509-512, 740-756`), not fire-and-forget.
- Browser auto-open uses the bare target without the token in argv: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:419-432`. The pairing URL is constructed with the token only in the hash at `~/ghq/github.com/pingdotgg/t3code/apps/server/src/startupAccess.ts:238-244`.
- CLI/server entry is one pipeline: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/cli/serverCommand.ts:37-73` resolves config, marks server running, and runs the server effect; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/server.ts:1507-1512` launches the single `runServer` layer.

**What our diff does**

- `apps/server/src/cli.ts:218-240` generates the token, writes the two-line handoff to stdout, optionally opens the browser, and only then calls `await startServer(...)`.
- `apps/server/src/cli.ts:152-159` implements default startup as `Layer.launch(...).pipe(NodeRuntime.runMain)`; `runCli` returns `0` immediately after `startServer` returns its void/launch promise.
- The packed-bin smoke test explicitly documents the race: `apps/server/scripts/smoke-packed-bin.ts:157-159` ("Listener may still be binding right after the handoff is printed").
- Our ADR already says no status message claims the listener is bound before startup completes (`docs/adr/0003-local-connector-auth.md:39`), but the handoff itself is still printed before binding.

**Verdict:** **Adopt/adapt** t3code's startup lifecycle ordering. Not an ADR conflict; it strengthens the ADR's separation of handoff and readiness.

**Rationale:** If the port is in use, permission fails, config drift occurs between the CLI's resolved config and the server's second resolution, or the layer build dies, the operator has already been handed a valid-looking token/URL and possibly a browser opened to a dead connector. It also makes startup failures bypass the CLI's exit-code/error-message handling.

**Recommendation:** Start the server first and resolve only after the listener is bound (and only then write the stdout handoff and optionally open the browser). Propagate startup failures to a concise stderr message and non-zero exit code, with no token printed. Keep the exact two-line stdout handoff and stdout-only token contract from ADR 0003. Add a test that occupies the port and asserts non-zero exit, empty stdout, no token in stderr.

**Priority:** P1 High

---

### 2. Auth/forbidden errors are message-only and client classification will not scale to future contract errors

**Category:** Error typing / shared contracts / client runtime

**What t3code does**

- Contract errors are structured tagged errors with machine-readable `code`/`reason`/optional failure reasons/`traceId`, HTTP status metadata, and `HttpServerRespondable` JSON responders: `~/ghq/github.com/pingdotgg/t3code/packages/contracts/src/environmentHttp.ts:198-343` (e.g. `EnvironmentAuthInvalidError` at `:216-234`, common error union at `:334-343`).
- The auth middleware contract is explicit and provides a principal service: `~/ghq/github.com/pingdotgg/t3code/packages/contracts/src/environmentHttp.ts:468-487`.
- Client request normalization preserves known contract errors first, maps schema errors, undeclared status, and transport failures into distinct tagged errors with context: `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/rpc/http.ts:164-208`; timeout handling is separate at `:233-247`.
- Client auth recovery only acts on specific machine-readable reasons (e.g. `reason === "invalid_credential"` plus credential failure reason) rather than string messages: `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/state/environmentHttpAuth.ts:295-311`.

**What our diff does**

- `packages/contracts/src/auth.ts:4-18` defines `ConnectorUnauthorized`/`ConnectorForbidden` with only `message: Schema.String`; no reason/code enum.
- `apps/server/src/http/security.ts:39-45` manually serializes `ConnectorForbidden` with `HttpServerResponse.schemaJson(...)` instead of letting the error class own its responder; t3code implements `HttpServerRespondable` on every contract error.
- `packages/client-runtime/src/connector/http.ts:83-133` maps any non-401/403 status to `ConnectorProtocolError`, discards status/cause context, and only recognizes the two contract classes plus transport/decode errors. When AWS proxy endpoints add declared 400/404/409/500 errors, this will collapse them into "protocol error" until rewritten.
- Tests currently lock the minimal shape: `apps/server/test/security.test.ts:64-95` asserts exact `{_tag, message}` bodies.
- Contract group only declares `ConnectorUnauthorized` on `describe` (`packages/contracts/src/connectorHttp.ts:20-27`) while the auth middleware itself declares both error types (`packages/contracts/src/auth.ts:25-32`).

**Verdict:** **Adapt** t3code's structured error contract pattern. This is compatible with ADR 0003's requirement for typed 401/403 errors (`docs/adr/0003-local-connector-auth.md:45-46`) and does not require cookies/scopes/OAuth.

**Rationale:** Machine-readable `reason` values keep logging, UI copy, and client behavior decoupled from server message wording, and make the client classifier extensible. `HttpServerRespondable` prevents drift between middleware-produced and handler-produced JSON responses. The ADR's threat model also depends on errors never echoing tokens; structured reasons make that property testable more cleanly than free text.

**Recommendation:** Add a small closed reason union on both errors, e.g. `ConnectorUnauthorized.reason: "missing_credential" | "invalid_credential"` and `ConnectorForbidden.reason: "host_not_allowed" | "origin_not_allowed"`. Implement `HttpServerRespondable` on both so the security middleware, auth middleware, and handlers share one encoder. Update the client classifier to preserve _declared contract errors_ generically (or an explicit union) before falling back to transport/timeout/schema/undeclared-status errors, and keep a status/cause field on `ConnectorProtocolError` for diagnostics. Keep messages generic and token-free.

**Priority:** P2 Medium

---

### 3. Dev Origins are always allowlisted in production, and `[::1]` Host is accepted although only `127.0.0.1` is bound

**Category:** Origin / Host / CORS configuration

**What t3code does**

- Dev CORS origins are only added when a dev origin/config exists; packaged servers use the non-credentialed wildcard path: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.ts:630-671` (dev origins at `:642-651`).
- Auth reachability policy distinguishes loopback from remote-reachable hosts and derives bootstrap methods from that: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuthPolicy.ts:22-27`; loopback bind parsing lives at `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/utils.ts:66-73`.
- Important boundary: t3code does **not** have our strict global Host allowlist and uses wildcard CORS by default. ADR 0003 explicitly rejects copying those choices (`docs/adr/0003-local-connector-auth.md:55-58,62,104`; plan `docs/plans/local-connector-transport-recommendation.md:54-62`).

**What our diff does**

- `apps/server/src/config.ts:19-22` defines fixed dev origins; `:105-119` always merges them into `allowedOrigins`, even when `CONNECTOR_WEB_ORIGIN` is the production HTTPS origin. Tests enshrine this at `apps/server/test/config.test.ts:107-135`.
- `apps/server/src/http/security.ts:20-24` allows `127.0.0.1:<port>`, `localhost:<port>`, and `[::1]:<port>` as Host values, but the listener binds only `127.0.0.1` (`apps/server/src/config.ts:4`, `apps/server/src/server.ts:81-86`).
- The allowed origin/header/method policy is otherwise strict and well tested: exact origin echo, `Vary: Origin`, no credentials, 204 preflight, disallowed origin 403 before auth (`apps/server/src/http/security.ts:69-111`; `apps/server/test/security.test.ts:148-357`).

**Verdict:** **Adapt** to make the allowlist explicit per ADR; **keep ADR 0003** on strict Origin rejection + Host allowlist and do not adopt t3code's wildcard CORS.

**Rationale:** ADR line 68/122 says dev origins are explicit configuration as well; hardcoding them into every production run widens the browser trust surface beyond the configured hosted origin for no benefit. Accepting an IPv6 Host the server does not listen on is unnecessary; ADR line 57 says "plus bracketed IPv6 loopback if supported", and it is not bound here.

**Recommendation:** Gate dev origins behind an explicit env/config value (for example `CONNECTOR_DEV_ORIGINS` or a development-only flag) instead of always merging constants; make production default the single configured `CONNECTOR_WEB_ORIGIN`. Drop `[::1]` from allowed hosts until the listener supports IPv6 bind, or derive allowed hosts from the actual bind config. Add tests for production-only allowlist and reject `[::1]` when unbound.

**Priority:** P2 Medium

---

### 4. Production CSP/security headers are declared but not shipped or verified by a hosting artifact

**Category:** Security headers / web packaging

**What t3code does**

- t3code serves its web SPA from the server itself and applies SPA framing headers directly on HTML responses: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.ts:1046-1050` (`Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`), applied at `:1159-1163`. Raw rendered documents get tighter sandbox/default-src CSPs in their own response builders, and security headers are tested (e.g. `apps/server/src/http.test.ts`).
- Because t3code's hosted/local UI is same-origin with the server, it does not need our cross-origin loopback `connect-src`. Our architecture is a hosted frontend calling loopback, so ADR 0003 deliberately requires the stronger CORS/CSP policy at `docs/adr/0003-local-connector-auth.md:61`.

**What our diff does**

- `apps/web/src/lib/security-headers.ts:14-55` defines the CSP (`connect-src 'self' http://127.0.0.1:*`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`, nosniff, referrer policy, X-Frame-Options) and production/dev variants.
- Only Vite dev/preview apply them: `apps/web/vite.config.ts:18-25` (`server.headers` dev, `preview.headers` production). There is no production hosting config (e.g. `_headers`, CDN/edge config, or deployment script) in the diff that applies them to `apps/web/dist`; the comment says the host "MUST" apply them.
- The only test checks the generator string, not an emitted response from a production-like server: `apps/web/src/lib/security-headers.test.ts:14-55`.

**Verdict:** **Adapt**; keep ADR 0003's CSP decision (do not reopen, and do not copy t3code's same-origin server-served SPA approach). The current `http://127.0.0.1:*` source matches ADR's temporary broad loopback allowance (`docs/adr/0003-local-connector-auth.md:61`; plan line 24 says narrow once hosting fixed).

**Rationale:** A security header that only exists in a TS module and Vite preview is one deployment step away from being missing in production. The module comment correctly identifies this risk, but nothing fails or alerts if the host omits the headers.

**Recommendation:** When the production hosted origin is chosen, commit the corresponding static hosting header config/artifact (for the chosen host) generated from the same `createSecurityHeaders` source of truth, and add a smoke/deploy check that fetches the hosted HTML/preview response and asserts CSP + security headers. Keep the dev/prod split and the no-`unsafe-inline` production assertions. Consider narrowing `connect-src` to the exact connector port when the port becomes fixed/configured.

**Priority:** P2 Medium

---

### 5. No request logging/redaction middleware exists despite ADR middleware order

**Category:** Server logging / secret handling

**What t3code does**

- Logs pass through credential redaction wrappers: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverLogger.ts:15-32` wraps console logger with `redactCauseCredentials` and pretty formatting; `:52-81` wires that into the logger layer (including OTLP logger).
- URL credential redaction and cause redaction are explicit shared helpers: `~/ghq/github.com/pingdotgg/t3code/packages/shared/src/observability.ts:419-423` redacts `wsTicket`/`dpop` query values; `:586-593` redacts causes by pretty-formatting and replacing credential params.
- Request tracing/logging redacts configured URLs and signed route params: `~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.ts:795-799` (redacted OTLP URL), `:825-826` (signed URL params). Pairing tokens are explicitly documented as stdout-only, not logger output (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:386-395`).

**What our diff does**

- `apps/server/src/http/security.ts:60-111` implements Host/Origin gate -> CORS/PNA; there is no request logging middleware.
- `apps/server/src/cli.ts:152-159` only routes Effect runtime logs to stderr via `Logger.LogToStderr`. No logger wrapper or redaction helper exists in the diff.
- Current happy path avoids printing `Authorization` because there is no request logger, and tests check token secrecy in errors/stderr (`apps/server/test/token.test.ts:97-108`; `apps/server/scripts/smoke-packed-bin.ts:142-143`), but future AWS proxy/error logging has no redaction defense.
- ADR 0003 explicitly orders middleware as "Request logging with redacted `Authorization` -> Host/Origin gate -> ..." (`docs/adr/0003-local-connector-auth.md:60`) and requires logs never print tokens (`:84`).

**Verdict:** **Adapt** t3code's redaction discipline, but keep it lightweight; do not port t3code's full observability/tracing layers (the plan explicitly rejects tracing/instrumentation machinery at `docs/plans/local-connector-transport-recommendation.md:60`).

**Rationale:** Once proxy operations log failures, request metadata or Effect causes can include headers/URLs or token-bearing values. Centralizing redaction before logging exists is much safer than retrofitting it after AWS calls ship. This is also an explicit ADR decision, not just a t3code preference.

**Recommendation:** Add a small logging wrapper/helper that redacts `authorization`, `proxy-authorization`, `cookie`, and known token-bearing fields and URL query params from causes and structured logs; either add a minimal request log middleware as the outermost layer (method, path without query, status, duration, no headers by default) or explicitly document/implement logging redaction before proxy routes land. Add a test asserting an authenticated request with a unique token never emits that token to captured logs.

**Priority:** P2 Medium

---

### 6. Dead duplicate launch path can start the connector without consent or token handoff

**Category:** Server CLI lifecycle / API surface hygiene

**What t3code does**

- There is one server launch pipeline: CLI command resolves config and runs the server layer (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/cli/serverCommand.ts:37-73`), and the server layer `runServer` is the single composition root (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/server.ts:1507-1512`). Packaging points at the built CLI bin (`~/ghq/github.com/pingdotgg/t3code/apps/server/package.json:10-15`).
- Startup-side auth output is owned by the startup service (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:386-432`), rather than an alternate server entrypoint generating its own token.

**What our diff does**

- `apps/server/src/server.ts:89-119` still exports `ServerLive` (uses `ConnectorToken.layer`, which generates a random token at `:83-86` of `apps/server/src/auth/token.ts`), `RuntimeLive`, and `main()`, which launches the server directly with no consent prompt, no handoff output, and no way for the operator to learn the token.
- The real entrypoint is `apps/server/src/main.ts:1-7` -> `cli.ts`; the Vite build includes only `src/main.ts` and `src/cli.ts` (`apps/server/vite.build.config.ts:25-29`). So the dead path is not in the published bin, but it remains an exported footgun for tests/importers and contradicts ADR 0003's consent/handoff guarantee.
- `ConnectorVersion = "0.1.0"` is hardcoded in `apps/server/src/server.ts:27-28` and duplicated in `apps/server/package.json:3`; it can drift from the package version.

**Verdict:** **Adapt/clean up**; consistent with ADR 0003 consent/handoff decisions.

**Rationale:** One security-sensitive launch path is easier to audit and test. Leaving a second path that starts the connector silently is exactly the kind of scaffold residue that undermines "explicit consent" and "handoff required" invariants. Version drift is a smaller contract hygiene issue but worth fixing while touching this file.

**Recommendation:** Remove or stop exporting `RuntimeLive`/`main`/`ServerLive` that auto-generate tokens; keep explicit test helpers (`ServerLiveForToken` / `ConnectorToken.layerOf`) and make the CLI the only production launcher. Derive `ConnectorVersion` from `package.json` at build time (or assert equality in tests). Update tests to not rely on the dead launch path.

**Priority:** P2 Medium

---

### 7. Packed-bin smoke tests validate packaging well but not protected auth/Origin behavior or bind failure

**Category:** Packaging / build / smoke tests

**What t3code does**

- Package conventions are similar: public server manifest with `bin`, `files: ["dist"]`, repository metadata, and build script (`~/ghq/github.com/pingdotgg/t3code/apps/server/package.json:1-25`), private workspace contracts export source (`~/ghq/github.com/pingdotgg/t3code/packages/contracts/package.json:1-33`).
- Its release/CLI smoke script extracts the shipped artifact and exercises the real executable: checks layout, runs `--version`, runs the service launcher failure case, and spawns `serve --host 127.0.0.1 --port <port> --no-browser` against the extracted binary (`~/ghq/github.com/pingdotgg/t3code/scripts/smoke-cli-archive.ts:61-160`).
- It tests actual auth/handoff behavior in unit/integration suites, including fragment take/strip (`~/ghq/github.com/pingdotgg/t3code/apps/web/src/authBootstrap.test.ts:217-222`), auth endpoints/tickets, and CORS (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.test.ts:154-195`).

**What our diff does**

- `apps/server/package.json:11-47` matches t3code's publishable bin/files/engines/publishConfig conventions; `apps/server/vite.build.config.ts:5-36` bundles contracts and externalizes only runtime deps.
- `apps/server/scripts/smoke-packed-bin.ts:205-341` packs with `pnpm pack`, checks tarball metadata, installs with `npm install --ignore-scripts --omit=dev`, checks invalid `PORT` and unknown arg behavior, and runs `verifyHandoff` (`:89-166`) to check exact two-line stdout, fragment token/port, no token in stderr, and `/health`.
- It does **not** assert the packaged server rejects a missing/wrong bearer token on `/connector` with 401, accepts the printed token with 200, rejects a disallowed Origin with 403, or handles a busy port with no handoff. These are covered in source tests (`apps/server/test/security.test.ts:118-216, 359-402`) but not through the installed artifact.

**Verdict:** **Adapt**; keep our packaging layout and smoke structure (it is already strong, matches t3code conventions, and verifies workspace bundling that t3code's workflow relies on differently).

**Rationale:** Packaging bugs often only appear through the built/installed binary (module resolution, env handling, shebang, installed dependency tree). Auth and handoff are the security-critical behaviors of this package; exercising them through the tarball catches wiring differences between source and build.

**Recommendation:** Extend `verifyHandoff` to call `GET /connector` with the handoff token (and allowed Origin) expecting 200, without token/wrong token expecting 401 with no token echo, and with disallowed Origin expecting 403. Add a busy-port case asserting non-zero exit, empty stdout, and no token in stderr after fixing finding 1.

**Priority:** P2 Medium

---

### 8. Browser sessionStorage access is unguarded at module load; t3code resolves storage with a safe memory fallback

**Category:** Client runtime state / browser storage

**What t3code does**

- `~/ghq/github.com/pingdotgg/t3code/apps/web/src/lib/storage.ts:42-79` provides `resolveStorage`: validates the storage object, wraps `getItem`/`setItem`/`removeItem` in try/catch, and falls back to an in-memory `StateStorage` for denied/quota/blocked storage.
- `~/ghq/github.com/pingdotgg/t3code/apps/web/src/hooks/useLocalStorage.ts:54-62, 85-94` wraps actual storage operations and maps failures to typed errors; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/lib/chunkReloadGuard.ts:5-18` wraps sessionStorage access in try/catch because storage can be unavailable in the browser.

**What our diff does**

- `packages/client-runtime/src/connector/storage.ts:53-58` calls `readGlobal("sessionStorage")` via `Reflect.get(globalThis, key)` in `browserSessionStorage()`, outside any try/catch. `packages/client-runtime/src/connector/browser.ts:1-4` also has no error boundary.
- The result is consumed at module scope in `apps/web/src/lib/connector.ts:23` (`layerConnectorStorage(browserSessionStorage())`), so a browser that throws `SecurityError` on the `sessionStorage` getter (privacy/sandboxed/blocked storage contexts) can break connector module initialization instead of degrading to memory-only, which ADR 0003 permits via optional per-tab storage (`docs/adr/0003-local-connector-auth.md:51`).
- Inside `makeConnectorStorage`, `getItem`/`setItem`/`removeItem` calls are already guarded (`packages/client-runtime/src/connector/storage.ts:86-143`), so only acquiring the storage object is the gap.

**Verdict:** **Adopt** t3code's safe storage resolution pattern. Compatible with ADR 0003 ("memory plus optionally sessionStorage"); keep no `localStorage`.

**Rationale:** Storage availability is an environment capability, not a precondition for loading the connector page; memory-only fallback keeps the connection functional for the tab lifetime and avoids crashing the whole connector lib at import time. This is also small and testable.

**Recommendation:** Wrap `readGlobal("sessionStorage")` in try/catch and return `undefined` (memory-only) on throw or non-object; add a test with a throwing `sessionStorage` getter/global stub. Keep the existing schema validation and never-`localStorage` tests.

**Priority:** P2 Medium

---

### 9. `ConnectorHttp` rebuilds the client/layer per validation and double-applies timeout

**Category:** Client runtime transport boundary

**What t3code does**

- HTTP client construction is separated from per-request execution: `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/rpc/http.ts:111-114` creates the `HttpApiClient` once, and `:124-152` caches group clients/URL builders per `HttpClient`/origin because building compiles codecs per endpoint and is expensive on constrained clients.
- Request timeout/error normalization is centralized (`~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/rpc/http.ts:233-247`); hedging is limited to idempotent requests (`:210-231`), and auth refresh loops only for DPoP (`~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/state/environmentHttpAuth.ts:236-321`).
- Browser request init is chosen per auth mode: bearer requests use `credentials: "omit"` and explicit auth header (`~/ghq/github.com/pingdotgg/t3code/apps/web/src/environments/primary/httpLayer.ts:39-61`; `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/state/environmentHttpAuth.ts:45-98`).

**What our diff does**

- `packages/client-runtime/src/connector/http.ts:163-212` builds `FetchHttpClient.layer`, auth layer, and `HttpApiClient.make` per `layerConnectorHttp(...)` call.
- `apps/web/src/lib/connector.ts:38-51` calls `layerConnectorHttp(...)` inside `requestDescriptor`, so every connect/retry/check rebuilds the layer and client.
- Timeout is applied twice: `HttpClient.timeout(baseClient, timeout)` at `packages/client-runtime/src/connector/http.ts:190-191` and `Effect.timeoutOrElse(...)` at `:200-203`.
- Positives to keep: bearer header through `HttpApiMiddleware.layerClient` (`packages/client-runtime/src/connector/http.ts:69-78`), `credentials: "omit"` at `:169-171`, trace propagation disabled at `:196-199` with test coverage (`packages/client-runtime/test/http.test.ts:116-136`), no retries on failures (`:159-169`), bounded timeout mapped to `ConnectorTimeout` (`:276-304`).

**Verdict:** **Adapt (future / low now)**. Do not port t3code's DPoP refresh, hedging, or large connection framework; keep ADR 0003's simple HTTP client.

**Rationale:** Today the connector validates once per connect and has only health/describe calls, so rebuild cost is negligible. Once AWS proxy operations arrive, rebuilding layers per request compiles codecs repeatedly and loses a single place to manage auth/connection state; the duplicate timeout is already redundant and could diverge in error mapping.

**Recommendation:** Keep one timeout mechanism (client-level or effect-level). Provide a reusable client layer/service keyed by credentials/base URL (or build inside `ConnectorConnection` once connected, invalidating on disconnect/credentials change) so future endpoints share it; retain no retries on mutations and the existing typed error classification. No ADR change.

**Priority:** P3 Low

---

### 10. Token is saved before server validation and a malformed new fragment leaves stale stored credentials

**Category:** Token handoff / storage lifecycle

**What t3code does**

- Browser takes the pairing token from the fragment, strips it immediately, and only establishes persistence through the server exchange path: `~/ghq/github.com/pingdotgg/t3code/apps/web/src/environments/primary/auth.ts:168-188` (peek/strip/take), `~/ghq/github.com/pingdotgg/t3code/packages/shared/src/remote.ts:148-175` (hash token extraction/strip), and `~/ghq/github.com/pingdotgg/t3code/apps/web/src/authBootstrap.test.ts:217-222` verifies hash removal. The server validates the pairing credential before issuing the session cookie (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/http.ts:334-375`); invalid credentials return typed 401 without setting a session.
- t3code's URL helper also accepts a query-string token fallback (`~/ghq/github.com/pingdotgg/t3code/packages/shared/src/remote.ts:148-156`) and its server can authenticate cookies; our ADR rejects both (query token and cookie session), so we should keep our stricter handoff.

**What our diff does**

- `packages/client-runtime/src/connector/connection.ts:200-224` strips the fragment and parses credentials; `:278-285` calls `connect()`, which immediately saves credentials to memory/sessionStorage at `:260-264`.
- `apps/web/src/lib/connector.ts:84-115` validates only _after_ `connectFromFragment()` already persisted the token; on 401 it calls `connection.disconnect()` to clear (`:72-74`), so normal failure is covered, but a tab close/crash between save and validation leaves an unvalidated token in sessionStorage.
- When a present fragment is malformed/invalid-port/invalid-token, `initializeConnector` returns a disconnected notice without loading or clearing prior stored credentials (`apps/web/src/lib/connector.ts:88-105`); a previously stored token from an earlier valid session in that tab remains in sessionStorage and will be loaded on the next reload without a fragment. `takeConnectorFragment` strips the invalid fragment first, which is good (`packages/client-runtime/src/connector/connection.ts:210-223`).

**Verdict:** **Adapt**; keep ADR 0003's fragment-only, memory + sessionStorage, no-cookie, no-`localStorage` decisions. Do not adopt t3code's query fallback or cookie persistence.

**Rationale:** Both issues are small edge cases but are about the security boundary of the token store: persist only validated credentials, and an explicit failed/new connect attempt should not silently fall back to stale credentials on the next reload.

**Recommendation:** Keep the token in memory after fragment parse, persist to sessionStorage only after `describe()` succeeds (or clear on malformed fragment/invalid credentials). On a malformed/invalid fragment failure, clear existing stored credentials and state before showing the notice; add tests for both transitions. Keep the "[fragment stripped before any network call]" assertion.

**Priority:** P3 Low

---

## ADR 0003 boundary checks (t3code patterns not to adopt)

| t3code pattern                                                                                                                                                                                                                                                                     | ADR 0003 decision                                                                                                                                                              | Call                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cookie browser session exchange, HttpOnly cookies, session expiry/revocation/renewal, session DB                                                                                                                                                                                   | Rejected; use per-process bearer token + fragment handoff, memory/sessionStorage only (`docs/adr/0003-local-connector-auth.md:66,101-103`)                                     | **Keep ADR.** No concrete requirement changed; cookies from hosted HTTPS to loopback HTTP remain problematic.                                     |
| DPoP proof keys, OAuth token endpoint, 18 scopes/authorization table, MCP client audience                                                                                                                                                                                          | Rejected as multi-client/remote machinery (`docs/adr/0003-local-connector-auth.md:66`; plan `docs/plans/local-connector-transport-recommendation.md:56-63`)                    | **Keep ADR.** Single-user connector only needs single bearer + typed 401/403.                                                                     |
| Pairing grant DB/TTL, startup pairing credential TTL, revocation controls, supervisor/registry                                                                                                                                                                                     | Rejected (`docs/adr/0003-local-connector-auth.md:66,95`)                                                                                                                       | **Keep ADR.** Revisit only if the connector becomes a long-lived background service or multi-user/multi-client tool.                              |
| Wildcard CORS (non-credentialed) and Origin-only checks tied to cookie auth; no general Host allowlist (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.ts:630-671`; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuth.ts:849-870, 943-952`)         | Explicit exact Origin allowlist with 403 rejection, Host allowlist, Vary: Origin, no credentials, PNA only for allowed origins (`docs/adr/0003-local-connector-auth.md:55-61`) | **Keep ADR; do not adopt t3code's looser CORS/Host handling.** Apply finding 3 (explicit dev origins, no unbound IPv6 host).                      |
| Query-string token fallback for pairing (`~/ghq/github.com/pingdotgg/t3code/packages/shared/src/remote.ts:148-156`)                                                                                                                                                                | Fragment-only token, never query string (`docs/adr/0003-local-connector-auth.md:31,50,102`)                                                                                    | **Keep ADR; reject query fallback.** Our parser already ignores/rejects query tokens (`packages/client-runtime/test/connection.test.ts:207-237`). |
| `localStorage` persistence for client state (used broadly in t3code web)                                                                                                                                                                                                           | Token only in memory + per-tab sessionStorage, never localStorage auto-reconnect (`docs/adr/0003-local-connector-auth.md:51,94,102,118`)                                       | **Keep ADR.** Finding 8 only adds a memory fallback if sessionStorage is inaccessible.                                                            |
| Effect tracing/instrumentation layers, multi-environment connection supervisor, request hedging, decode caches, protocol version negotiation                                                                                                                                       | Explicitly not ported for this phase (`docs/plans/local-connector-transport-recommendation.md:54-62`)                                                                          | **Keep ADR/plan.** Finding 5 adds only minimal redaction; finding 9 only client reuse.                                                            |
| WebSocket ticket/renewal/Dpop socket auth (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/http.ts:170-173`; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuth.ts:1622-1631`)                                                                        | Phase 2 deferred; short-lived single-use HTTP-minted ticket when added (`docs/adr/0003-local-connector-auth.md:67`)                                                            | **Keep ADR.** Do not ship WS auth now.                                                                                                            |
| No pre-start consent warning; CLI starts local server directly                                                                                                                                                                                                                     | Explicit consent warning before start, `--yes` only bypass (`docs/adr/0003-local-connector-auth.md:30,38-39`)                                                                  | **Keep ADR (t3code's absence is not a pattern to copy).** Our clack/readline stderr UX matches ADR.                                               |
| `parseBearerToken` accepts `/^Bearer /i` then trims remainder (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuth.ts:793-800`); timing-safe helper compares decoded base64url bytes (`~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/utils.ts:88-98`) | Strict anchored single Bearer parse; SHA-256 + timingSafeEqual on equal-length digests; reject malformed/duplicate (`docs/adr/0003-local-connector-auth.md:44-45`)             | **Keep ADR; our implementation is stricter and tested** (`apps/server/src/auth/token.ts:6-51`; `apps/server/test/token.test.ts:29-80`).           |

---

## Strengths worth keeping

- **Contract layering matches t3code's best idea.** Shared Effect Schema contracts are the single source of truth (`packages/contracts/src/connectorHttp.ts:5-33`; `packages/contracts/src/auth.ts:4-32`), with client `HttpApiClient` and middleware (`packages/client-runtime/src/connector/http.ts:188-212`), and auth middleware provides a principal service (`apps/server/src/auth/middleware.ts:11-30`). This mirrors `~/ghq/github.com/pingdotgg/t3code/packages/contracts/src/environmentHttp.ts:468-487, 629-674`, `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/rpc/http.ts:111-114`, and `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/http.ts:259-291` without importing the rejected machinery.
- **Auth verification is stronger than t3code for our threat model.** 256-bit generation, strict header regex, SHA-256 + timing-safe compare, no token echo, and no-opaque `replace("Bearer ", "")` (`apps/server/src/auth/token.ts:4-62`; tests `apps/server/test/token.test.ts:16-108`). Keep.
- **Origin/Host/CORS/PNA implementation is a real rejection gate, not just header omission.** `apps/server/src/http/security.ts:69-111` rejects before auth; tests cover missing/spoofed Host, disallowed Origin on protected and health routes, exact CORS echo/headers, `Vary: Origin`, no credentials, 204 preflight, PNA only for allowed origins, and valid-bearer no-Origin (`apps/server/test/security.test.ts:97-420`). This is exactly the hardening ADR 0003 added over t3code/npmx.
- **Handoff is hash-only and stripped before network.** `packages/client-runtime/src/connector/connection.ts:64-224`, `apps/web/src/lib/connector.ts:82-115`; tests cover query-token ignore, invalid fragment strip, and no localStorage (`packages/client-runtime/test/connection.test.ts:207-251`; `packages/client-runtime/test/storage.test.ts:83-140`). Keep.
- **Consent UX is compliant and better isolated.** Clack/readline split, default No, explicit `y`/`yes`, decline/cancel/EOF exit 0 with no token/listener/stdout, stderr-only prompts, `--yes` still warns (`apps/server/src/auth/consent.ts:9-165`; `apps/server/src/cli.ts:200-224`; tests `apps/server/test/cli.test.ts:167-380`). Keep; do not copy t3code's lack of consent.
- **Packaging layout follows the reference conventions and is verified with a packed tarball smoke test** that checks publishable metadata, bundled contracts, no `workspace:`, shebang preservation, and installed bin behavior (`apps/server/package.json:11-47`; `apps/server/vite.build.config.ts:5-36`; `apps/server/scripts/smoke-packed-bin.ts:205-341`). Keep and extend per finding 7.
- **Client tests encode failure boundaries cleanly.** Typed 401/403 preservation, no retries, omitted credentials, disabled trace headers, timeout mapping, schema/decode mapping, undeclared-status mapping, and no token leakage (`packages/client-runtime/test/http.test.ts:82-360`); web failure-state mapping keeps credentials out of UI state (`apps/web/src/features/connector/model.ts:72-125`). Keep.

---

## Reference verification

All cited t3code paths/lines were checked on disk at the pinned checkout; key anchors verified include:

- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/startupAccess.ts:238-244, 268-286`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverRuntimeStartup.ts:386-395, 419-432, 698-716, 740-756`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/server.ts:1137-1141` and `~/ghq/github.com/pingdotgg/t3code/apps/server/src/server.ts:1507-1512`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.ts:630-671, 795-799, 825-826, 1046-1050, 1159-1163`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/http.ts:221-246, 259-291, 334-375`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuth.ts:793-800, 849-870, 935-985, 1518-1546, 1622-1631`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/utils.ts:66-73, 88-98`; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/ReusableDevAuth.ts:21-31`; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/SessionStore.ts:562-575, 731-760, 868-922`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/auth/EnvironmentAuthPolicy.ts:22-27`; `~/ghq/github.com/pingdotgg/t3code/apps/server/src/serverLogger.ts:15-32, 52-81`
- `~/ghq/github.com/pingdotgg/t3code/packages/contracts/src/environmentHttp.ts:198-343, 334-343, 468-487, 629-674`
- `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/rpc/http.ts:111-114, 124-152, 164-208, 210-247`; `~/ghq/github.com/pingdotgg/t3code/packages/client-runtime/src/state/environmentHttpAuth.ts:45-98, 236-321`
- `~/ghq/github.com/pingdotgg/t3code/packages/shared/src/observability.ts:419-423, 586-593`; `~/ghq/github.com/pingdotgg/t3code/packages/shared/src/remote.ts:148-175`
- `~/ghq/github.com/pingdotgg/t3code/apps/web/src/environments/primary/auth.ts:168-188`; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/environments/primary/httpLayer.ts:39-61`; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/lib/storage.ts:42-79`; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/hooks/useLocalStorage.ts:54-62, 85-94`; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/lib/chunkReloadGuard.ts:5-18`
- `~/ghq/github.com/pingdotgg/t3code/apps/server/src/http.test.ts:154-195`; `~/ghq/github.com/pingdotgg/t3code/apps/web/src/authBootstrap.test.ts:217-222`; `~/ghq/github.com/pingdotgg/t3code/apps/server/package.json:10-25`; `~/ghq/github.com/pingdotgg/t3code/packages/contracts/package.json:1-33`; `~/ghq/github.com/pingdotgg/t3code/scripts/smoke-cli-archive.ts:61-160`

All cited opencode-lightsail paths/line ranges were also checked against the current branch working tree, including the ADR (`docs/adr/0003-local-connector-auth.md`), plan, server/client/web implementation, tests, and package/build configuration.
