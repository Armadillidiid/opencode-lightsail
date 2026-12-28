# Recommendation: Local connector transport and browser-only auth

Status: accepted, adopted 2026-12-28
Date: 2026-12-28
ADR: [0003: Local connector authentication and threat model](../adr/0003-local-connector-auth.md)
Scope: `apps/server` Local connector + future `apps/web` connector client in opencode-lightsail

## TL;DR

Adopt **t3code's Effect contract/transport layering**, plus **npmx-connector's local auth model hardened with t3code's browser handoff**:

1. **Contracts first**: one private `@opencode-bazook/contracts` package using **Effect v4 Schema**, defining:
   - the main **Effect `HttpApi`** contract (typed HTTP client via `HttpApiClient` over `FetchHttpClient`),
   - optionally later, an **Effect `RpcGroup`** over WebSocket for streams/long-running operations.
2. **No axios, no React Query.** Server calls use `HttpApiClient` / `RpcClient`; Effect services own business logic. Plain `fetch` is reserved for raw files, binary/media streams, external URLs, and similar non-contract traffic.
3. **Start HTTP-only.** Our Local connector is request/response (health + future AWS proxy calls). Add WebSocket RPC only when operation progress/events/subscriptions actually need it.
4. **Auth: browser-held per-process token, never ambient local access.**
   - fixed loopback bind `127.0.0.1:48456` (existing decision; `PORT` override allowed),
   - explicit consent prompt before server starts, with explicit `--yes` bypass only,
   - 256-bit random token generated per process (128-bit minimum), held only in memory server-side,
   - token handed to browser via URL **fragment** (`#token=...&port=...`), stripped immediately; stored in memory / `sessionStorage` (never `localStorage` auto-reconnect),
   - strict `Authorization: Bearer <token>` on every non-health endpoint, timing-safe comparison, typed 401,
   - explicit `Origin` allowlist + rejection of unknown `Origin`, `Host` allowlist (DNS-rebinding guard), CORS without credentials, PNA preflight header only for allowed origins,
   - CSP on hosted web app with `connect-src 'self' http://127.0.0.1:*` (narrow to exact port/origin once hosting is fixed).
5. **Do not port t3code's full auth/multi-surface machinery** (DPoP, OAuth, 18 scopes, cookies/session renewal, T3 Connect, custom WS framing, supervisor/registry). Take the typed transport/contracts shape and the proven browser handoff; take npmx's connector threat model.

Keep the existing Effect `4.2.2` stack and repo conventions (`apps/server` currently has the health-only scaffold using `HttpApi`, `HttpApiBuilder`, `NodeHttpServer`, fixed loopback host and default port `48456`).

---

## Why these two references

### t3code (read-only reference: `~/ghq/github.com/pingdotgg/t3code`)

**What to copy**

- **Shared Effect Schema contracts** in a workspace package (`packages/contracts`, Effect `4.2.0`).
  - HTTP contract: `packages/contracts/src/environmentHttp.ts` — `HttpApi.make("environment")` with typed groups/endpoints; errors are `Schema.TaggedError` with `{ httpApiStatus: 401/403/... }` and `HttpServerRespondable` JSON responders; auth middleware is `HttpApiMiddleware.Service<...>` with `security: { bearer: HttpApiSecurity.bearer }` (`environmentHttp.ts:198-343,470-487`).
  - RPC contract (for later): `packages/contracts/src/rpc.ts` — `Rpc.make(tag, { payload, success, error, stream?: true })`, grouped with `RpcGroup.make(...).middleware(...)` (`rpc.ts:2774-3061`).
  - Branded IDs/tagged errors: `packages/contracts/src/baseSchemas.ts:313-360`.
- **Client layer** in a separate `packages/client-runtime`:
  - HTTP: `HttpApiClient.make(EnvironmentHttpApi, { baseUrl })` over `FetchHttpClient.layer` (`packages/client-runtime/src/rpc/http.ts:95-114`; `apps/web/src/environments/primary/httpClient.ts:8-25`; `apps/web/src/lib/runtime.ts:24,45-60`).
  - Auth headers: client `HttpApiMiddleware.layerClient` / request mapping (`packages/client-runtime/src/state/environmentHttpAuth.ts`; local Effect example `.opencode/references/effect/ai-docs/src/51_http-server/10_basics.ts:70-117`).
  - RPC (later): `RpcClient.make(WsRpcClientGroup)` + `RpcClient.makeProtocolSocket` + `RpcSerialization.layerJson` + `Socket.layerWebSocket` (`packages/client-runtime/src/rpc/protocol.ts:6-13`, `session.ts:586-716`).
  - Typed error normalization: `executeEnvironmentHttpRequest` / `failRemoteRequest` in `rpc/http.ts:164-247` turns transport/schema errors into contract error types.
- **Server side**:
  - `HttpApiBuilder.layer(Api)` + per-group `HttpApiBuilder.group(...)` handlers calling Effect services (`apps/server/src/server.ts:994-1010`, e.g. `apps/server/src/project/http.ts:33-80`).
  - Auth middleware implemented as a Layer providing a principal/scopes service (`apps/server/src/auth/http.ts:259-295`).
  - `NodeHttpServer` once; `HttpRouter.serve(...)` (`server.ts:430-453,1455-1461`).
- **Schemas/types are the source of truth**: request encode/decode, response encode/decode, typed errors, and both HTTP + RPC clients derive from the same package.
- **No axios / React Query**: web uses `@effect/atom-react` + `effect/reactivity` atoms with a query/command layer built on Effect (`packages/client-runtime/src/state/runtime.ts`; `apps/web/src/state/query.ts`). Plain `fetch` is used for raw media/files, device streams, guest routes without a session, external resources, and XHR uploads with progress (`apps/web/src/components/files/...`, `apps/web/src/components/device/deviceHubApi.ts`, etc.).
- **Browser handoff worth stealing**: pairing token is put in the URL **fragment** (`/pair#token=...`), never query; browser reads it once, strips it from history before submit, holds it only transiently, then exchanges it for a host-only `HttpOnly; SameSite=Lax` session cookie for local browser. Startup prints pairing URL to stdout only, and the browser is opened at the **bare origin** without the token in argv (`apps/server/src/startupAccess.ts:238-246`, `apps/server/src/serverRuntimeStartup.ts:386-431`, `packages/shared/src/remote.ts:148-175`, `apps/web/src/environments/primary/auth.ts:168-187`).

**What NOT to copy for our localhost-only connector**

- 18-scope authorization table + duplicate client guard (`packages/contracts/src/auth.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `clientRpcPermissions.ts`). Our connector is single-user; a single process-scoped bearer token + typed 401/403 is enough unless we later add multiple clients/roles.
- DPoP proof keys, replay marker store, OAuth token endpoint, renewable sessions, session revocation/expiry, pairing grant DB/TTL, desktop bootstrap/dev token, legacy cookie migration.
- WebSocket tickets/audience split/renewal (keep only a simple short-lived upgrade ticket when WS RPC is added).
- Cookie session handling for cross-origin hosted UI: cookies from `https://hosted-app` to `http://127.0.0.1` face third-party/SameSite/secure constraints and CSRF concerns. Use `Authorization: Bearer` + `credentials: "omit"` instead.
- Multi-environment registry/catalog/routes/supervisor (~11k lines in `packages/client-runtime/src/connection`), request hedging, reconnect session replacement logic, custom WS framing/ack windows/idle pings, config stream deltas/compaction, decode caches/persistence, protocol version negotiation, tracing/instrumentation layers.
- T3 Connect/relay/Tailscale/SSH peer links, guest links, MCP OAuth, webhooks, preview browser streams, device hub.
- T3's broad CORS wildcard is only tolerable because auth is a non-cookie header; for our connector still use an explicit origin allowlist. Its cookie path also has no general Host allowlist, and `HttpMiddleware.cors` in Effect does **not** reject disallowed origins (it only omits headers; empty `allowedOrigins` means `*`). We must add a real Origin/Host gate separately.
- t3code's `effect` is `4.2.0` with patches; ours is `4.2.2` catalog. Stay on `4.2.2` and verify APIs against `.opencode/references/effect`. (Effect HttpApi/Rpc APIs are marked unstable; pin versions.)

### npmx connector (read-only reference: `~/ghq/github.com/npmx-dev/npmx.dev`)

Most similar deployment model to ours: hosted web app → local CLI server on loopback, `npx npmx-connector`, default `127.0.0.1:31415`.

**Borrow**

- Loopback bind only; explicit user consent warning before start, `--yes` only explicit bypass (`cli/src/cli.ts:53-118`).
- 128-bit per-process random token in memory (we recommend 256-bit/32 bytes), printed with connect URL + manual token; no auto-open browser (`cli/src/server.ts:75-77`, `cli/src/logger.ts:59-69`).
- CORS exact production origin + explicit local dev origins; `Authorization: Bearer` on all sensitive endpoints; `/connect` body-token handshake at most (we can avoid an unauthenticated handshake endpoint entirely and use a protected `describe/session` call) (`cli/src/server.ts:83-155`).
- Token ingestion from URL, immediate URL cleanup, bounded timeouts, mapped errors ("Could not reach connector. Is it running?" / "Invalid token" / "Connection lost") (`app/composables/useConnector.ts:83-155,180-223`).
- CSP security headers on hosted app incl. `connect-src` for loopback connector (`modules/security-headers.ts:46-60,69-101`).
- Proof that "only browser" is achievable via **token possession**, not via CORS. CORS only lets browser JS read responses; local processes ignore it. The token is the access gate; Origin/Host checks are defense-in-depth for browser pages.

**Harden relative to npmx**

- npmx puts token in URL **query** (sent to hosted server/logs before cleanup) and persists it in `localStorage` with auto-reconnect; no expiry/rotation; non-timing-safe `!==`, unanchored `replace('Bearer ', '')`; no Host allowlist; server keeps token valid after UI disconnect.
- Our version: URL **fragment** only; strip immediately; memory/sessionStorage (no localStorage auto-reconnect); strict single Bearer parse; constant-time compare; process-lifetime token rotated on restart; reject unknown Origin; Host allowlist; rate-limit failed auth lightly; no token in logs/errors; health is the only unauthenticated endpoint and returns only `{ "status": "ok" }`.

---

## Target architecture for opencode-lightsail

### Package / file layout

```text
packages/
  contracts/                         @opencode-bazook/contracts (private, exports TS source, deps: effect only)
    src/
      index.ts
      auth.ts                        token/principal schemas, ConnectorUnauthorized, ConnectorForbidden
      connectorHttp.ts               HttpApi.make("connector") + public health group + protected group + auth middleware
      rpc.ts                         (phase 2) RpcGroup/Rpc definitions + RpcMiddleware
      ids.ts / errors.ts             branded IDs + tagged errors as needed
  client-runtime/                    @opencode-bazook/client-runtime (private, deps: effect, contracts)
    src/
      index.ts
      connector/
        http.ts                      HttpApiClient.make + FetchHttpClient + auth request middleware + typed error mapping
        connection.ts               token/port state service, fragment parsing, connect/disconnect, storage adapter
        rpc.ts                       (phase 2) RpcClient protocol/session + simple reconnect/resubscribe
        storage.ts                   memory/sessionStorage only; never localStorage auto-reconnect
apps/server/
  src/
    main.ts                           CLI: consent, token generation, startup URL/output, then launch server
    server.ts                         existing loopback/port/config wiring + HttpApiBuilder + security middleware
    auth/
      token.ts                        generate/verify token (timing-safe, strict Bearer)
      consent.ts                      warning + explicit confirmation; --yes bypass
    http/
      security.ts                     Host/Origin validation, CORS, PNA preflight, security headers
    api.ts                            delete or re-export from contracts (single source of truth)
    test/
      health.test.ts                  existing
      port.test.ts                    existing
      auth.test.ts                    good/missing/bad bearer via HttpApiTest (follow local Effect fixture test pattern)
      origin.test.ts                  allowed/disallowed Origin, preflight/PNA, Host spoof rejection
      token.test.ts                   generation, compare, no token in logs/errors
apps/web/
  src/
    lib/connector.ts                  ManagedRuntime/AtomRuntime for client-runtime layer
    features/connector/...            /connect route + status/connection UI + thin hooks
    state/...                         @effect/atom-react atoms for connector state (no React Query)
  index.html / hosting headers        CSP connect-src 'self' http://127.0.0.1:* (tighten when origin/port fixed)
docs/adr/0003-local-connector-auth.md threat model + auth/CORS/CSP/consent decisions
```

### Contracts package (single source of truth)

Move the current `Health` schema/API out of `apps/server/src/api.ts` into `packages/contracts/src/connectorHttp.ts`; `apps/server` and future `apps/web` both import it. Use Effect Schema for request/response/errors; no zod in the wire contract.

Shape (verified against `.opencode/references/effect/ai-docs/src/51_http-server/fixtures/api/Authorization.ts` and current server style):

```ts
// packages/contracts/src/connectorHttp.ts (sketch)
import { Context, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

export class ConnectorUnauthorized extends Schema.TaggedError<ConnectorUnauthorized>()(
  "ConnectorUnauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

export class ConnectorForbidden extends Schema.TaggedError<ConnectorForbidden>()(
  "ConnectorForbidden",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

export class ConnectorPrincipal extends Context.Service<
  ConnectorPrincipal,
  { readonly scope: "local-browser" }
>()("opencode-bazook/connector/Principal") {}

export class ConnectorAuth extends HttpApiMiddleware.Service<
  ConnectorAuth,
  { provides: ConnectorPrincipal }
>()("opencode-bazook/connector/Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
  error: ConnectorUnauthorized,
}) {}

export const Health = Schema.Struct({ status: Schema.Literal("ok") });

// Public: only health, no sensitive data.
export const HealthApi = HttpApiGroup.make("health", { topLevel: true }).add(
  HttpApiEndpoint.get("health", "/health", { success: Health }),
);

// Protected: every future connector endpoint goes here; middleware is on the group.
export const ConnectorApiGroup = HttpApiGroup.make("connector")
  .add(
    HttpApiEndpoint.get("describe", "/connector", {
      success: Schema.Struct({ version: Schema.String /* ... */ }),
      error: ConnectorUnauthorized,
    }),
    // future: proxy/infra endpoints...
  )
  .middleware(ConnectorAuth);

export const ConnectorApi = HttpApi.make("connector")
  .add(HealthApi)
  .add(ConnectorApiGroup);
```

Notes:

- Client auth middleware: `HttpApiMiddleware.layerClient(ConnectorAuth, ({ next, request }) => next(HttpClientRequest.bearerToken(request, token.value)))` (same pattern as Effect docs fixture). Use `Redacted` for token in services/code.
- No unauthenticated `/connect` body-token route is required: the browser calls protected `GET /connector` with Bearer to validate token and fetch descriptor. If we want npmx parity later, add a rate-limited `POST /connect` only with explicit need; it adds an unauthenticated surface.
- `HttpApiSecurity.bearer` + middleware gives typed 401 errors and OpenAPI metadata automatically.
- For phase 2 RPC, define a `ConnectorRpcGroup` with `Rpc.make(...)` and a typed `RpcMiddleware.Service`; share Effect Schema payloads with HTTP. Do not duplicate types.

### Server auth + security middleware

1. **Token service** (`apps/server/src/auth/token.ts`):
   - Generate once at process startup: `crypto.randomBytes(32).toString("base64url")` (or hex; 256-bit; 128-bit minimum).
   - Keep only in server memory; never write to disk/config/DB; restart = new token.
   - Verify: require exactly `Authorization: Bearer <token>`; parse strictly; compare with `crypto.timingSafeEqual` on equal-length buffers (hash both with SHA-256 first if lengths vary); on failure fail typed `ConnectorUnauthorized` without echoing token/expected value.
   - Small in-memory failed-attempt delay/backoff if desired; 256-bit entropy already makes online guessing irrelevant.
2. **CLI consent + handoff** (`apps/server/src/main.ts`, `auth/consent.ts`):
   - Print warning: connector allows the browser app to invoke Local connector operations (future AWS proxy) using this process's credentials/permissions.
   - Require explicit confirmation unless `--yes` supplied (npmx pattern).
   - Print token + URL to stdout only, e.g. `<web-origin>/connect#token=<token>&port=48456`; optionally `--open` opens the bare web origin (no token in argv); default does not auto-open (npmx) or offer explicit `--open`. Never put token in argv/env/log lines unless explicit stdout.
   - Keep server loopback-only `127.0.0.1`; do not add `--host 0.0.0.0` for this connector (existing locked decision).
3. **Security middleware** (`apps/server/src/http/security.ts`):
   - Middleware order: request logging (redact Authorization) → Host/Origin gate → CORS/preflight/PNA headers → route/API (auth middleware runs on protected group).
   - `Host` allowlist: `127.0.0.1:<port>`, `localhost:<port>` (and bracketed IPv6 loopback if supported); reject mismatched Host (DNS rebinding defense).
   - `Origin` allowlist: exact hosted web origin from config + explicit dev origins (e.g. `http://localhost:5173`/`http://localhost:3000`); no wildcard, no unknown localhost ports unless deliberate. For browser routes, reject disallowed Origin with typed 403. Decide whether missing Origin + valid Bearer is allowed for tests/curl; recommended for tests/automation (Origin is not authentication); forbid missing Origin on any cookie-based route (we should not use cookies).
   - CORS: configure `HttpMiddleware.cors({ allowedOrigins: explicitList, allowedMethods: [...], allowedHeaders: ["authorization","content-type"], credentials: false })`; add a separate rejection layer because Effect's CORS middleware does not reject disallowed origins and empty list means wildcard. Echo `Vary: Origin`; preflight returns 204 for allowed origins. Add `Access-Control-Allow-Private-Network: true` to successful PNA preflights/responses for allowed origins only (Chrome HTTPS→loopback). No `Access-Control-Allow-Credentials`.
   - Health route stays unauthenticated `{ status: "ok" }`.
4. **Web hosting CSP**:
   - `default-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:* (dev only as needed); frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'` plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`.
   - Keep token out of query string (fragment not sent to hosted origin server; strip immediately in browser with `history.replaceState`).

### Client runtime + web wiring

- `packages/client-runtime/src/connector/http.ts`:
  - `layerConnectorHttp(layer: { baseUrl; token; fetch })` builds `HttpApiClient.make(ConnectorApi, { baseUrl })` using `FetchHttpClient.layer` provided with `globalThis.fetch` and client auth middleware injecting Bearer from `Redacted` token. Map network/timeout/schema/HTTP errors into typed `ConnectorUnreachable`, `ConnectorUnauthorized`, `ConnectorProtocolError` etc. Use explicit bounded timeouts. No request retries on mutations.
  - Provide as a `Context.Service`/Layer; app runtime is a `ManagedRuntime` or `Atom.runtime` established once in `apps/web/src/lib/connector.ts`.
- `packages/client-runtime/src/connector/connection.ts`:
  - Token/port lifecycle: parse `location.hash` `#token=...&port=...`, validate port `1..65535`, strip hash immediately, keep token in memory; optionally persist to `sessionStorage` per-tab (never `localStorage` default, no auto-reconnect across sessions). `disconnect()` clears memory/storage and runtime state.
  - Base URL scheme: start `http://127.0.0.1:<port>`; optionally probe/fallback `https://` only if we add mkcert support for Safari/Brave (see open questions). Use typed errors to show "connector not running / invalid token / connection lost".
  - Do not send token to any hosted server endpoint; all token exchange is browser → loopback only.
- **Web state**: add `@effect/atom-react` (same major as effect `4.2.2`) + `client-runtime`. Maintain a small atom set for connector state/health/future queries; do not port t3code's ~1k-line multi-environment query/scheduler framework yet. If React server state grows, add thin atom family helpers (stale time, refresh, invalidation) based on `effect/reactivity` `Atom`/`AsyncResult` like `packages/client-runtime/src/state/runtime.ts`, without multi-environment/IndexedDB persistence machinery.
- Plain `fetch` remains allowed only for raw/binary/media/external requests (none currently); no axios anywhere.

### Phase 2 (only when needed): Effect RPC over WebSocket

Add when the local connector proxies long-running AWS operations and needs progress/events/streams:

- Contract: `packages/contracts/src/rpc.ts` — `Rpc.make` for unary commands, subscriptions (`stream: true`), typed errors; `RpcGroup.make(...).middleware(ConnectorRpcAuth)`.
- Server: `GET /ws` using `RpcServer.makeProtocolWithHttpEffectWebsocket` + `RpcSerialization.layerJson`; authenticate upgrade before upgrading; `RpcServer.make(group, {})` with handler layers. See t3code `apps/server/src/ws.ts:5149-5156,5206-5222` as reference, but skip frame splitting/ack windows/idle ping cohorts unless measured needed.
- Browser WebSocket cannot set Authorization headers: authenticate HTTP first, mint a **short-lived, single-use, audience-scoped WebSocket ticket** via protected HTTP `POST /connector/ws-ticket` (5 min TTL, stored in memory/DB-free in-process if single process), pass in `?ticket=` for upgrade; validate at upgrade and bind socket lifetime to token/session lifetime. Never put the long-lived connector token in a WebSocket URL.
- Client: `RpcClient.make(ConnectorRpcGroup)` + `RpcClient.makeProtocolSocket` + `Socket.layerWebSocket` + `RpcSerialization.layerJson`; implement simple reconnect with capped backoff and resubscribe active streams (t3code's `subscribeDynamicMapped` is a reference, not a dependency); never replay mutations automatically.
- Token rotation/revocation: connector token rotates on process restart; invalidating socket connections on restart is automatic (server gone). If a "disconnect/revoke" control is added later, close live sockets.

---

## Implementation sequence

1. **Contracts extraction**: create `packages/contracts`; move health contract there; implement `ConnectorAuth` middleware + `ConnectorUnauthorized/Forbidden`; run existing health test against contracts. Verify Node 24 native TS import through workspace symlink.
2. **Server auth baseline**: token service, strict Bearer middleware, consent/CLI startup output (fragment URL), loopback bind preserved. Add `HttpApiTest` tests for good/missing/malformed/wrong bearer, no token leak in errors/logs.
3. **Origin/Host/CORS/PNA**: explicit allowlist + rejecting middleware + preflight tests; Host spoof rejection; health remains public.
4. **Client runtime + web connect flow**: add `client-runtime`, `@effect/atom-react`, fragment parser/strip, memory/sessionStorage storage, typed errors, connect route/UI, CSP headers.
5. **ADR 0003** recording: loopback-only, per-process bearer token, fragment handoff, origin/host allowlists, no cookies, no localStorage auto-reconnect, threat model and non-goals (same-user malware can read terminal/sessionStorage; CORS is not auth).
6. **Phase 2 WS RPC** only when streaming requirements exist; add contract + ticket endpoint + minimal session/reconnect tests.

### Acceptance criteria

- Protected endpoints reject missing/malformed/wrong token with typed 401 and no sensitive data/leak; valid Bearer succeeds.
- Disallowed/missing-where-required Origin rejected; allowed preflight returns exact ACAO (no `*`), correct methods/headers, PNA header only for allowed origins; Host spoof rejected.
- Server only listens on `127.0.0.1` (or explicitly configured loopback); `PORT` validation preserved; `/health` returns only `{ "status": "ok" }`.
- Token is generated per process with >=128 bits (target 256), not persisted server-side, not logged/echoed, not in query string; URL fragment stripped before any network call; no `localStorage` auto-reconnect.
- Browser flow works from hosted origin over HTTPS to loopback HTTP in target browsers (document Chromium vs Safari/Brave behavior; decide TLS fallback).
- No axios, no React Query, no zod in wire contracts; shared contracts imported by server and web; Effect schema/client encode/decode tested.

## Open questions before implementation

1. **Production hosted web origin** (needed for exact CORS allowlist and CSP `connect-src`): not chosen yet in `docs/architecture.md` / web plan. Choose and keep dev origins explicit.
2. **Token persistence UX**: recommend memory + `sessionStorage` (reload survives, new tab needs token re-entry). If strictest security chosen, memory-only. Never `localStorage` auto-reconnect. (Resolved in ADR 0003: memory + per-tab `sessionStorage` only.)
3. **TLS / browser compatibility**: Chrome/Edge allow HTTPS page → `http://127.0.0.1` loopback; Safari/Brave may block. Decide whether to add optional mkcert HTTPS local server (Drizzle-style) or document supported browsers; test before shipping. (Resolved in ADR 0003: Chromium HTTPS-to-loopback HTTP only for now; document Safari/Brave limitations; mkcert deferred.)
4. **No-Origin requests**: allow absent Origin only when valid Bearer is present (for tests/curl/automation) vs strictly require allowlisted Origin on all protected routes. Origin is not auth; token is. Recommend allowing valid-token no-Origin for tests/CLI but rejecting any present unknown Origin. (Resolved in ADR 0003: valid-Bearer no-Origin allowed; present unknown Origin rejected.)
5. **Package/CLI name** (e.g. `@opencode-bazook/connector` vs server bin) and whether `apps/server` eventually gets a `bin`/`npx` entrypoint; out of scope for scaffold but needed for npmx-style distribution. (Resolved in ADR 0003: public package `@opencode-bazook/server` with bin `opencode-bazook-connector`, bundled JavaScript `dist/cli.mjs` and `dist/index.mjs`, and clack interactive consent on stderr.)
6. **Whether health stays unauthenticated** (locked decision says yes for scaffold; revisit if health exposes anything beyond status).
7. **RPC timing**: defer until AWS proxy needs progress/streams; don't ship WS transport before a consumer exists.

## References

- Current scaffold: `docs/plans/server-scaffold.md`, `apps/server/src/api.ts`, `apps/server/src/server.ts`, `apps/server/test/health.test.ts`.
- Prior connector research: `/tmp/opencode/handoff-local-connector.md`.
- Effect v4 local refs: `.opencode/skills/effect/SKILL.md`, `.opencode/references/effect/ai-docs/src/51_http-server/10_basics.ts`, `20_testing.ts`, `fixtures/api/Authorization.ts`, `fixtures/server/Authorization.ts`, `packages/effect/src/rpc/RpcClient.ts`, `RpcServer.ts`.
- t3code: `~/ghq/github.com/pingdotgg/t3code/packages/contracts/src/environmentHttp.ts`, `rpc.ts`, `baseSchemas.ts`; `packages/client-runtime/src/rpc/http.ts`, `protocol.ts`, `session.ts`, `state/runtime.ts`; `apps/web/src/environments/primary/httpClient.ts`, `httpLayer.ts`, `apps/web/src/lib/runtime.ts`; `apps/server/src/server.ts`, `http.ts`, `ws.ts`, `auth/http.ts`, `auth/RpcAuthorization.ts`, `startupAccess.ts`; docs `docs/internals/02_effect-services.md`, `04_environment-auth.md`, `09_connection-runtime.md`.
- npmx connector: `~/ghq/github.com/npmx-dev/npmx.dev/cli/src/cli.ts`, `cli/src/server.ts`, `cli/src/logger.ts`, `app/composables/useConnector.ts`, `modules/security-headers.ts`.
