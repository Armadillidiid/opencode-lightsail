# Local connector authentication and threat model

The Local connector is a loopback HTTP service on the operator's computer that the hosted frontend calls to reach infrastructure operations. The browser is the only intended client. Access is gated by a per-process bearer token handed to the browser in a URL fragment, combined with Origin, Host, CORS, Private Network Access (PNA), and Content Security Policy (CSP) defenses. This ADR records the accepted transport, authentication, and security decisions and the threat model for [the Local connector transport recommendation](../plans/local-connector-transport-recommendation.md).

## Status

accepted (2026-12-28)

Amended (2026-12-29) for the Connect gate, manual token entry, and `--port` CLI flag. Accepted status and threat model are unchanged. Amended again (2026-12-29) for the shortened consent warning, interactive AWS auth status steps, and the interactive TTY connect handoff; the threat model is unchanged. Amended again (2026-12-29) for browser request-site and malformed raw request target hardening when mutating Deployment endpoints were added; the threat model is unchanged.

## Context

The hosted frontend runs on a remote HTTPS origin, while the Local connector runs as a local process on the operator's machine with the operator's local privileges and future AWS proxy responsibilities. The browser cannot rely on ambient localhost trust: any web page in the browser and any local process can attempt requests to loopback, and DNS rebinding can point a remote hostname at `127.0.0.1`. CORS only controls whether browser JavaScript may read responses; it is not an authentication mechanism.

Earlier plans left authentication, Origin/Host validation, CORS/PNA, CSP, consent, and the token handoff out of scope for the initial `apps/server` scaffold (`docs/plans/server-scaffold.md`). The [local connector transport recommendation](../plans/local-connector-transport-recommendation.md) evaluates t3code and npmx connector designs and selects an HTTP-first, browser-held per-process token model hardened for this single-user Local connector. This ADR turns that recommendation's accepted decisions into repo policy and supersedes the scaffold's deferred auth/security scope and `apps/server/src/api.ts` as the health contract location.

Terminology follows [GLOSSARY.md](../../GLOSSARY.md): `Local connector` is the operator-machine process; `hosted frontend` is the browser application served from the hosted web origin; `OpenCode server` is the separate process on the Instance.

This decision builds on the Phase 1 scaffold decisions already locked in `docs/plans/server-scaffold.md`: `apps/server` is the Local connector, binds strictly to loopback `127.0.0.1` with default port `48456`, and serves schema-first Effect HTTP APIs. The auth/security model applies to the shared contracts and future proxy endpoints.

## Decision

### Transport and contracts

- **HTTP first.** Start with request/response HTTP over the Effect v4 `HttpApi` contract. Do not add WebSocket RPC until a streaming or progress consumer exists (phase 2, deferred).
- **Shared contracts.** Extract the health contract and all future Local connector request/response/error schemas into a private `@opencode-bazook/contracts` package using Effect v4 Schema. `apps/server` and the future hosted frontend client both import it; no zod in wire contracts, no axios, and no React Query. Plain `fetch` is reserved for raw files, binary/media streams, external URLs, and similar non-contract traffic.
- **No unauthenticated handshake route.** Do not add an unauthenticated `/connect` body-token route. The browser validates the token and fetches the connector descriptor through a protected endpoint using `Authorization: Bearer`.

### Bind, consent, and startup handoff

- **Loopback only.** Bind strictly to `127.0.0.1`, never `0.0.0.0` or another interface. Default port `48456`. Allow the `PORT` environment override and the CLI `--port <n>` / `--port=<n>` flag, both validated as an integer in `1..65535` and failing fast on invalid values; precedence is the CLI flag, then `PORT`, then `48456`. Invalid or missing `--port` values exit `2` with usage on stderr. Do not add a `--host` option for the Local connector.
- **Explicit consent.** Before starting, print a single-sentence warning that the Local connector lets the hosted frontend access the operator's AWS CLI and any authenticated contexts: `This allows <web-origin> to access your AWS CLI and any authenticated contexts.` Render it orange on an interactive TTY when `NO_COLOR` is unset and uncolored otherwise. Ask `Do you accept?` (readline `Do you accept? [y/N] ` when non-interactive), defaulting to No. Require explicit confirmation unless the operator passes `--yes`; `--yes` is the only bypass and stays in `--help` and the runbook rather than in the warning. No automatic consent.
- **Startup handoff.** After the listener binds, print the connect URL in the form `<web-origin>/connect#token=<token>&port=<port>` using the selected port. Non-interactive runs print only the two-line stdout handoff (`Connect URL:` then `Manual token:`) with no ANSI styling and no token on stderr. Interactive TTY runs render a clack box on stderr titled `Click to connect` with `Open: <handoffUrl>` and `Or paste token manually: <token>`, then static `➜ Listening on: http://127.0.0.1:<port>/` and `● Waiting for connection... (Press Ctrl+C to stop)` status lines, and omit the raw stdout handoff. Never put the token in a query string, argv, environment variables, or log lines; the token appears on stderr only in the interactive TTY box. Default does not auto-open a browser; `--open` opens the bare hosted frontend origin without the token in argv. Never send the token to a hosted frontend server endpoint; token exchange is browser-to-loopback only.
- **Health.** `GET /health` remains the only unauthenticated endpoint and returns only `{ "status": "ok" }`, with no dependency checks, versions, or other data. The Connect gate may poll `GET /health` while awaiting a token to show whether the connector is running; `/health` grants no authentication and a token is still required to establish a Connector session.

### CLI distribution and terminal UX

- **Package and bin names.** `apps/server` publishes as the public npm package `@opencode-bazook/server` (MIT, `publishConfig.access = "public"`, `engines.node >= 24`) with the bin name `opencode-bazook-connector`. Source workflows remain `pnpm --filter @opencode-bazook/server run dev` and `start`; the installed entrypoint is `opencode-bazook-connector` / `npx @opencode-bazook/server`.
- **Published artifact.** `build` (also run by `prepack`) uses Vite in Node SSR mode to emit runnable JavaScript at `dist/cli.mjs` (preserving `#!/usr/bin/env node`) and `dist/index.mjs`. The build bundles the private `@opencode-bazook/contracts` workspace package into the output, so the published tarball has no dependency on an unpublished workspace package; runtime dependencies are `@clack/prompts`, `effect`, and `@effect/platform-node`, and `files` is `["dist"]`.
- **Interactive consent UX.** In an interactive TTY without `--yes`, render a `@clack/prompts` intro, the orange warning sentence, and the `Do you accept?` confirmation to stderr only, with confirmation defaulting to No. Decline, clack cancel (`isCancel`), and EOF exit cleanly with code 0 without generating a token, binding a listener, or writing stdout. Non-TTY, piped, or EOF input prints the plain warning and uses a readline line prompt `Do you accept? [y/N] ` that accepts only explicit `y`/`yes` and never auto-accepts or hangs. `--yes` is the only prompt bypass and still prints the warning to stderr. The interactive profile prompt reads `AWS profile (optional)` with the default credential chain placeholder.
- **Interactive AWS auth status.** In an interactive TTY, show a spinner `Checking AWS authentication...` tied to the STS caller-identity check. When unauthenticated and after profile validation, show the orange warning `Not logged in to AWS. Starting CLI login...`, run the existing login command with child output on stderr, re-check, and show `Authenticated as: <arn>`. Failures keep the existing error path, and non-interactive runs keep plain output with no spinner or status steps.
- **Stream and secret separation.** All clack prompts, logs, warnings, cancellation, starting, interactive auth status, and interactive handoff messages go to stderr; in non-interactive runs stdout stays the exact two-line handoff (`Connect URL` with fragment-only token and port, then `Manual token`) with no ANSI styling. No token appears in clack prompts outside the interactive TTY handoff box, structured logs, errors, or argv, and no status message claims the listener is bound or ready before startup completes. The token appears on stderr only in the interactive TTY handoff box when stderr is a TTY; non-TTY stderr never carries the token.

### Token generation, storage, and verification

- **Per-process 256-bit bearer token.** Generate the token once at process startup with 256 bits of cryptographic randomness (32 random bytes, e.g. `crypto.randomBytes(32).toString("base64url")`). Hold it only in server memory; never write it to disk, config, database, or logs. Restart rotates the token.
- **Strict single Bearer parse.** Every protected endpoint requires exactly `Authorization: Bearer <token>`. Parse the header strictly with a single anchored scheme check; reject missing, duplicate, malformed, or wrongly typed headers. Never use loose `replace("Bearer ", "")` parsing.
- **Timing-safe comparison.** Compare the presented token with the expected token using SHA-256 plus a timing-safe equality check on equal-length digests (hashing first avoids length leakage and handles varying input lengths). On any failure return a typed `ConnectorUnauthorized` (`401`) and never echo the token or expected value in responses or errors. Use typed `ConnectorForbidden` (`403`) for Origin/Host policy rejections. A small in-memory failed-attempt delay/backoff is optional; 256-bit entropy makes online guessing infeasible.
- **Typed errors.** Protected contracts declare typed `ConnectorUnauthorized` (401) and `ConnectorForbidden` (403) errors using Effect `Schema.TaggedError` with `{ httpApiStatus }` and `HttpApiSecurity.bearer` middleware.

### Browser handoff and storage

- **Fragment handoff.** Deliver the token to the browser in the URL fragment `#token=<token>&port=<port>` so it is never sent to the hosted frontend server, referrer headers, or server logs. The browser parses the fragment once, validates the port (`1..65535`), and strips the fragment immediately with `history.replaceState` before making any network call.
- **Manual token entry.** The Connect gate accepts a manually pasted token and port override as an alternative to the fragment handoff. Validate the token through the protected `describe` endpoint and save it only after success, using the same memory plus per-tab `sessionStorage` rules as fragment handoff. Never put the token in a query string, `localStorage`, or cookies.
- **Browser memory plus per-tab `sessionStorage` only.** Keep the active token in browser memory and optionally persist it to per-tab `sessionStorage` so a reload survives and a new tab needs token re-entry. Never use `localStorage` and never implement auto-reconnect persistence across sessions. `disconnect()` clears memory, `sessionStorage`, and runtime connection state. Use `credentials: "omit"` and never store the token in a cookie.

### Origin, Host, CORS, PNA, and CSP

- **Origin allowlist with rejection.** Maintain an explicit exact `Origin` allowlist consisting of the configured production hosted frontend origin plus explicit local dev origins. Reject any present, unknown, or disallowed `Origin` with typed `403`. No wildcards, and do not accept arbitrary localhost ports. Implement an explicit rejection layer because Effect v4's CORS middleware only omits headers for disallowed origins and treats an empty allowlist as `*`.
- **Valid-Bearer no-Origin allowed.** Allow requests with no `Origin` header when they carry a valid Bearer token, for tests, CLI, and automation. `Origin` is not authentication; the bearer token is. Reject any present unknown `Origin` even with a valid token. (Cookie-based routes are not supported; if ever added, they would require `Origin`.)
- **Host allowlist.** Allow only exact loopback Host values for the bound port: `127.0.0.1:<port>` and `localhost:<port>` (plus bracketed IPv6 loopback if supported). Reject mismatched `Host` headers as a DNS-rebinding defense.
- **CORS without credentials.** Emit CORS headers only for allowlisted origins, echoing `Vary: Origin`, with explicit methods and `Authorization`/`Content-Type` headers and preflight `204`. Never emit `Access-Control-Allow-Credentials` and never use `*`. Browser requests use `credentials: "omit"` with an explicit bearer header.
- **PNA only for allowed origins.** Emit `Access-Control-Allow-Private-Network: true` on successful Private Network Access preflight/responses only for allowlisted origins (Chromium HTTPS page to loopback). Never emit it for disallowed origins.
- **Browser request-site and raw request target hardening.** Reject malformed raw request targets before routing with typed `400` `ConnectorInvalidRequest` (`kind: "malformed_target"`): the target must start with one `/` and not `//`, must not contain `#`, `\`, or `;`, and the raw path before `?` must have no empty `//` segment, no `.` or `..` segment, forbidden or control characters, or invalid percent-encoding after up to three percent-decoding passes. Reject browser navigation requests with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Site: cross-site` or `same-site` with typed `403` `ConnectorForbidden` (`reason: "request_site_not_allowed"`). Present unknown Origin remains rejected; allowed-origin CORS fetches and preflights and clients without fetch metadata remain allowed subject to Host, Origin, raw-target, and bearer checks. Host and Origin validation runs before raw-target and request-site checks.
- **Security middleware order.** Error-response request logging (method, redacted URL, status; no headers or cookies) → Host/Origin gate → raw-target and request-site checks → CORS/preflight/PNA headers → route handlers → bearer auth middleware on the protected API group. Request logs are emitted only for responses with status `>= 400`; URL query values matched by `UrlParams.CurrentRedactedNames` (Effect defaults plus credential query names such as `token`, `api_key`, `secret`, `password`) are replaced with `REDACTED`. All connector Effect logs pass through a redacting logger that masks credential headers (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`), token-bearing structured fields, and credential query values in annotations and formatted causes before emission.
- **CSP and security headers on the hosted frontend.** Serve `default-src 'self'; connect-src 'self' http://127.0.0.1:*` (plus explicit dev origins as needed), narrowing to the exact connector origin/port once fixed, together with `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY`. Keep the token out of query strings and fragments out of hosted server logs.

### Browser support and scope boundaries

- **Chromium loopback HTTP for now.** Support HTTPS hosted frontend pages calling `http://127.0.0.1:<port>` in Chromium-based browsers (Chrome/Edge) for now. Safari and Brave may block or restrict HTTPS-page-to-loopback-HTTP requests; document those limitations. An optional `mkcert` HTTPS Local connector fallback is deferred.
- **No cookies, DPoP, OAuth, scopes, or supervisor.** Do not port t3code's cookie sessions, DPoP proof keys, OAuth endpoint, 18-scope authorization table, session renewal/revocation, pairing grant DB, multi-environment registry/catalog, or supervisor machinery. A single-user Local connector uses one process-scoped bearer token and typed 401/403 errors.
- **Phase 2 WebSocket RPC deferred.** Do not ship WebSocket transport until a streaming/progress consumer exists. When added, authenticate with a short-lived, single-use, audience-scoped upgrade ticket minted through a protected HTTP endpoint; never put the long-lived connector token in a WebSocket URL.
- **Unresolved hosted frontend origin.** The production hosted frontend origin is not yet chosen; it remains an explicit configuration input for the Origin allowlist, CSP `connect-src`, and startup connect URL. Dev origins are explicit configuration as well.

## Threat model

### Assets

- The per-process bearer token and the authority it grants: invoking future Local connector infrastructure operations with the operator's local credentials and permissions.
- Local connector responses containing infrastructure data.
- The hosted frontend origin's integrity and the browser tab's local token.

### Adversaries and mitigations

- **Unauthenticated network or LAN attacker.** The Local connector binds only to `127.0.0.1`, so it is not reachable from the network. No remote listener or `0.0.0.0` bind exists.
- **Malicious or unknown website in the browser.** It can send cross-origin requests to loopback, but cannot read the token because the token is held by the hosted frontend origin (memory/`sessionStorage` is origin-scoped) and never in cookies or ambient browser credentials. Protected endpoints require a valid Bearer token, and present unknown `Origin` values are rejected with typed 403. CORS omits credentials and wildcards; PNA headers are emitted only for allowed origins. CSP limits which origins the hosted frontend can connect to.
- **DNS rebinding.** A remote hostname resolving to `127.0.0.1` fails the Host allowlist before reaching routes, in addition to Origin and bearer checks.
- **Token guessing, timing, or brute force.** 256-bit random token per process; strict header parse; SHA-256 plus timing-safe comparison; generic typed 401 without echoing expected or presented token.
- **Token leakage via URL, logs, or hosted server.** Fragment handoff keeps the token out of HTTP requests, query strings, and referrers; the browser strips the fragment before any network call; startup prints the token to the operator's terminal only, via stdout in non-interactive runs or the interactive TTY stderr box when stderr is a TTY, the same terminal channel already visible to same-user processes; error-response request logs never include headers or cookies and redact credential-like URL query values; structured logs and causes redact credential headers and token-bearing fields and query values; errors never include tokens.
- **Token persistence and later tab compromise.** Memory plus per-tab `sessionStorage` only, cleared on disconnect; no `localStorage` auto-reconnect; server restart rotates and invalidates the token; new tabs require token re-entry.
- **Unprotected side channels.** `/health` is the only unauthenticated route and leaks only `{ "status": "ok" }`.
- **Mixed-content and PNA blocking.** Chromium allows HTTPS-page-to-`http://127.0.0.1`; PNA preflight is answered for allowlisted origins. Safari/Brave limitations are documented and TLS fallback is deferred.
- **Compromised hosted frontend or XSS in its origin.** While the tab is open, scripts on the trusted hosted frontend origin can read the token from memory/`sessionStorage` and call the Local connector. This is accepted as the trust boundary of the hosted frontend origin; CSP and dependency hygiene limit injection, and the token dies on disconnect/process restart.

### Non-goals

- **Stopping same-user malware or other malicious local processes.** Same-user processes can read terminal output, process memory, and browser storage, and already share the operator's local credentials and AWS access. The token gate protects against unauthenticated local browser pages and network access, not a compromised same-user account.
- **Treating CORS as access control.** CORS only controls browser response reads; local processes ignore it. The bearer token is the access gate; Origin/Host checks and CORS are defense-in-depth for browser pages.
- **Automatic reconnection or persistent login across sessions/tabs.** No `localStorage`, no long-lived refresh credentials, and no auto-reconnect after process restart.
- **Multi-user scopes, roles, cookies, DPoP, OAuth, or a connector supervisor/registry.** Out of scope for this single-user Local connector; add only with a concrete new requirement.
- **Remote or LAN exposure of the Local connector.** No non-loopback bind and no remote access mode.
- **Preventing a compromised hosted frontend origin or malicious browser extension from using an active token.** Out of scope beyond CSP and origin isolation.

## Considered options

- **Cookie sessions or ambient localhost trust.** Rejected. Hosted HTTPS to loopback HTTP cookies face third-party/SameSite/Secure and CSRF constraints; ambient trust also lets any local browser page call the connector. Use `Authorization: Bearer` plus `credentials: "omit"`.
- **Token in URL query string or `localStorage` with auto-reconnect.** Rejected. Query strings leak to hosted servers, logs, and history; `localStorage` persists beyond the session. Use the fragment plus memory/per-tab `sessionStorage`.
- **Port t3code's full auth machinery (DPoP, OAuth, scopes, pairing grants, supervisor).** Rejected. It is built for multi-environment/multi-client services; a single process-scoped bearer token with typed 401/403 covers this single-user Local connector.
- **Wildcard CORS or CORS-only protection.** Rejected. CORS is not authentication; explicit Origin allowlist with rejection plus bearer auth is required.
- **Strictly require Origin on every protected route.** Rejected. Origin is not authentication, and tests/curl/automation need valid-Bearer requests without Origin. Present unknown Origin is still rejected. This is the accepted user decision.
- **Require HTTPS/mkcert for the Local connector now.** Rejected for now. Chromium works with loopback HTTP; Safari/Brave behavior is documented and mkcert fallback is deferred.
- **Add WebSocket RPC now.** Rejected. No streaming/progress consumer exists yet; HTTP request/response is enough.

## Consequences

- The Local connector requires an explicit hosted frontend origin configuration for Origin allowlist, CSP `connect-src`, and startup connect URL. Dev origins are explicit, not inferred from arbitrary localhost ports.
- Operators must confirm the consent warning or pass `--yes` on every start, and re-enter/redo the fragment handoff when opening a new tab or after the Local connector restarts.
- The browser flow supports Chromium-based browsers over HTTPS-page-to-loopback-HTTP; Safari/Brave limitations must be documented in the hosted frontend until a TLS fallback is added.
- The health contract moves to the shared contracts package; `apps/server` keeps only wiring and the protected group middleware.
- Security middleware must implement explicit Origin rejection and Host validation because Effect's CORS middleware does not reject disallowed origins; tests cover missing/malformed/wrong bearer, unknown Origin, Host spoofing, preflight/PNA, and no token leakage.
- The token is lost on Local connector restart and never persisted server-side or in `localStorage`.
- The Local connector ships as the public npm package `@opencode-bazook/server` with bin `opencode-bazook-connector`, built as bundled runnable JavaScript that carries the contracts code rather than a private workspace dependency.
- The Local connector CLI accepts `--port <n>` and `--port=<n>` with precedence over `PORT`, and the handoff URL uses the selected port.
- Interactive TTY runs render the orange consent sentence, `Do you accept?`, AWS auth status steps, and a stderr connect box (`Click to connect`) with listening/waiting status lines; non-interactive runs keep the plain warning and the exact two-line `Connect URL:`/`Manual token:` stdout handoff. The token appears on stderr only in the interactive TTY box and still never in structured logs, errors, or argv.
- The Connect gate is the default Client screen at `/` until a Connector session exists; manual token entry validates before saving, and losing the connector returns to the gate. Once connected, `/` is the Deployment list, `/new` is the Deployment form, and `/deployments/$id` is Deployment details.
- Raw request targets and cross-site/same-site browser navigations are rejected globally before routing with typed 400/403 responses, while allowed-origin CORS fetches and clients without fetch metadata remain allowed subject to Host, Origin, raw-target, and bearer checks.
- When no usable session is known (disconnected or rejected-token states), the Connect gate polls unauthenticated `/health` about every two seconds, and retryable stored or manual credentials auto-retry about every two seconds with an attempt count until connected or rejected; `/health` still returns only status and grants no auth. A single controller mounted at the app root owns initialization, retry attempts, and retry/health scheduling so navigation and multiple consumers cannot duplicate or reset them; each poll waits for the previous request and in-flight probes abort when the port, state, or mount changes. While connected, the app quietly revalidates through the protected describe endpoint about every five seconds and on focus or visibility so connector loss returns to the gate with connection-lost status.
- User decisions recorded here: browser memory plus per-tab `sessionStorage` only (never `localStorage` auto-reconnect); Chromium HTTPS-to-loopback HTTP only for now; valid-Bearer no-Origin requests allowed while present unknown Origin is rejected.

## Unresolved configurable items

- **Production hosted frontend origin.** Still unchosen and must be an explicit configuration value for Origin allowlist, CSP `connect-src`, and the startup connect URL. Local dev origins are explicit configuration as well.
- **TLS fallback for Safari/Brave.** Optional `mkcert` HTTPS Local connector support is deferred until browser testing justifies it; document supported browsers in the meantime.
- **Optional failed-attempt delay/backoff.** Lightweight in-memory backoff may be added if desired; it is not required for security because the token has 256 bits of entropy.
- **Health authentication revisit.** `/health` stays unauthenticated returning only `{ "status": "ok" }`; revisit only if it ever exposes anything beyond status.
