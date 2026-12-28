# Thermo-Nuclear Code Quality Review: Local Connector Branch

## Scope and Diff Summary

Reviewed committed diff `main...HEAD` (commits `4f51a1c..eac51f5`) on `feat/scaffold-server`: 63 files, +6282/-13. The work adds:

- `packages/contracts`: Effect v4 Schema/HttpApi contracts and auth middleware contract.
- `packages/client-runtime`: browser connector credentials, fragment parsing, sessionStorage persistence, connection service, and typed HttpApi client.
- `apps/server`: Local connector CLI (consent prompt, handoff output, browser open, Vite-packed bin), loopback HTTP server, bearer token verification, Host/Origin/CORS/PNA security middleware.
- `apps/web`: `/connect` route, connector state atoms/model, connect page, and CSP/security headers.
- Docs, ADR 0003, plan updates, and the packed-bin smoke script.

No production file crosses 1000 lines. The main concerns are not local nits: they are duplicated ownership/state, a split contract boundary between CLI and browser, dead parallel code paths left from the scaffold, and missed code-judo simplifications in the new web connector state machine.

## Prioritized Findings

### 1. [High] Config is resolved twice, the resolved config is dead on the default CLI path, and server startup is fire-and-forget

**Location**

- `apps/server/src/cli.ts:108-121` (`loadConnectorConfig` builds its own `ConfigProvider.fromEnv`).
- `apps/server/src/cli.ts:123-127` (`StartServerOptions` carries `config` and `env`).
- `apps/server/src/cli.ts:152-159` (`defaultStartServer` ignores `config` and only destructures `{ token, env }`).
- `apps/server/src/cli.ts:220-241` (handoff written to stdout, then `await startServer(...)`, then `return 0`).
- `apps/server/src/server.ts:77-87` and `:102-115` (`makeServerRuntimeLive` rebuilds `ConfigProvider` from env; the layer graph re-reads `PortConfig`/`ConnectorConfig`).
- `apps/server/src/server.ts:94-119` (`RuntimeConfigProvider`, `RuntimeLive`, and `main` are now dead scaffold exports; `main.ts` only calls `runCli`).
- `apps/server/src/server.ts:26` (re-exports `DefaultPort`, `Host`, `PortConfig` owned by `config.ts`).

**Problem**

The CLI resolves `ConnectorConfig` for consent, the warning origin, and the handoff URL, then throws that resolved object away on the default start path. `server.ts` independently resolves the same env variables again when constructing the HTTP server layer. `StartServerOptions.config` is unused by `defaultStartServer`, so the type promises a handoff of resolved configuration that does not exist.

At the same time, `defaultStartServer` launches `Layer.launch(...).pipe(NodeRuntime.runMain)` and returns `void`. `runCli` returns exit code `0` immediately after printing the handoff, before the listener has bound. A bind failure or startup error is outside the CLI's error handling and exit-code path.

**Why it matters**

This creates a split source of truth for the most security-sensitive server values: the origin shown in the consent warning/handoff and the origin/host/port enforced by the HTTP listener and Origin allowlist can drift if config sources change or validation is tightened in one path. The dead `main()`/`RuntimeLive` composition also gives the repo two competing server entrypoints, and the unused `config` field makes the CLI/server boundary misleading to future maintainers. Printing the handoff before the server is actually ready turns a startup failure into a confusing "valid connect URL that cannot connect" experience.

**Recommendation / code-judo move**

Make the resolved `ConnectorConfigService` the single input to the server runtime:

- Load config once at the CLI edge, then build the server layer from that object (for example `makeServerLiveForToken(token, config)` providing `Layer.succeed(ConnectorConfig, config)` and `NodeHttpServer.layer(...)` with `config.host`/`config.port` directly). Remove `ConfigProvider`/`PortConfig` re-reading from `server.ts`.
- Delete `RuntimeConfigProvider`, `RuntimeLive`, and `server.ts`'s `main`; delete the `config.ts` re-exports and have tests import `DefaultPort`/`PortConfig` from `config.ts`.
- Make `StartServerOptions` either contain `config` only (no redundant `env`) or make `startServer` genuinely consume it. Have `startServer` return a promise/Effect that resolves after listen success and rejects on failure; emit the handoff only after readiness, or at minimum propagate startup failure into the CLI exit code.
- Keep `toEnvRecord`/`ConfigProvider.fromEnv` in one small helper in `config.ts` if any test still needs it, instead of duplicating the provider construction in `cli.ts` and `server.ts`.

### 2. [High] Two connection state machines track the same lifecycle, and retry/check duplicate the revalidation flow

**Location**

- `packages/client-runtime/src/connector/connection.ts:226-292` (`ConnectorConnection` owns `stateRef`, `getState`, `connectedState`, `load`, `connect`, `disconnect`).
- `packages/client-runtime/src/connector/credentials.ts:10-23` (`ConnectorDisconnectedState`/`ConnectorConnectedState`).
- `apps/web/src/lib/connector.ts:34-76` (`connectorStateAtom` plus `validateCredentials`).
- `apps/web/src/lib/connector.ts:126-171` (`retryConnectorAtom` and `checkConnectorAtom` repeat the same flow).
- `apps/web/src/lib/connector.ts:132-146` and `:154-169` (both look up `connection.getState()`, re-read token/port, set `connecting`, validate, set result).

**Problem**

There are two independent models of "connected":

1. `ConnectorConnection.stateRef` stores only `connected`/`disconnected`, token, port, and derived `baseUrl`.
2. `connectorStateAtom` stores nine UI states plus descriptor/port/notice.

Neither owns the full truth. The web layer must call `connection.getState()` just to recover token/port, even though the atom already has port and the service's status is not the UI lifecycle. `retryConnectorAtom` and `checkConnectorAtom` are near-copies whose only difference is nullable argument handling and whether `previous` is included. The derived `baseUrl` in `ConnectorConnectionState` also duplicates the canonical `connectorBaseUrl` helper.

**Why it matters**

Every new connection state or transition has to be encoded in the service Ref, the web atom, the failure mapper, and the retry/check commands. A 401 causes `validateCredentials` to call `connection.disconnect()`, mutating one store, while the caller separately writes the other store; any future transition that updates one and not the other creates stale token/status behavior. The duplicated retry/check bodies will drift, and the extra state-layer service adds indirection to an already small browser flow.

**Recommendation / code-judo move**

Collapse to one lifecycle owner:

- Shrink `ConnectorConnection` to a credentials/session store: `load(): Option<ConnectorCredentials>`, `save`, `clear`, and fragment ingestion that returns validated credentials. Remove `Ref`, `getState`, `ConnectorConnectionState`, `connectedState`, and the derived `baseUrl`. Let the web `connectorStateAtom` be the only connection lifecycle state.
- Replace `retryConnectorAtom` + `checkConnectorAtom` with one `revalidateConnectorAtom` (or a shared `revalidate(connection, previous?)` helper) that reads credentials from the store, sets `connecting`, runs `validateCredentials`, and writes the result. The UI can still expose separate buttons with labels, but the orchestration exists once.
- Use `connectorBaseUrl(port)` everywhere the page currently hardcodes `http://127.0.0.1:${port}` (`ConnectorConnectPage.tsx:75,171`).

### 3. [High] Web `lib` depends on a feature module, and connector status presentation is spread across parallel switches and boolean conditions

**Location**

- `apps/web/src/lib/connector.ts:14-21` imports `describeConnectorFailure`, `fragmentErrorNotice`, and state types from `#/features/connector/model.ts`.
- `apps/web/src/features/connector/use-connector.ts:3-9` imports atoms from `#/lib/connector.ts`.
- `apps/web/src/features/connector/model.ts:25-125` (state union, fragment notice mapping, failure mapping).
- `apps/web/src/features/connector/ConnectorConnectPage.tsx:25-38` (`disconnectedDescription` switch).
- `apps/web/src/features/connector/ConnectorConnectPage.tsx:40-116` (`statusView` switch over all states).
- `apps/web/src/features/connector/ConnectorConnectPage.tsx:121-132` and `:161-190` (`connectedInfo`, `canRetry`, `canCheck`, `canDisconnect`, button labels).
- `apps/web/src/features/connector/model.ts:77-125` (`describeConnectorFailure` instanceof chain with duplicate fallback) and `:18`/`ConnectorConnectPage.tsx:33-34` (dead `unexpected-error` notice).

**Problem**

The shared runtime layer depends on a feature UI model while the feature hook depends on the runtime layer. Module ownership is inverted: `model.ts` mixes client-runtime error classification, UI state types, and presentation notices, and `lib/connector.ts` imports the feature module to write atoms.

Adding one state requires coordinated edits in `ConnectorState`, `fragmentErrorNotice`, `describeConnectorFailure`, `statusView`, `disconnectedDescription`, `canRetry`/`canCheck`/`canDisconnect`, and the button label conditional. `describeConnectorFailure` uses an `instanceof` chain whose `ConnectorProtocolError` branch (`:116-121`) is identical to the final fallback (`:122-125`); a new `ConnectorClientError` member compiles and silently becomes `protocol-error`. `"unexpected-error"` is a `DisconnectedNotice` branch that no producer ever sets.

**Why it matters**

This is the classic "one state, many special cases" maintainability trap: the UI works today, but the state model has no single exhaustive owner, and the dependency direction makes future reuse of connector state from another feature awkward. The dead branches make the mapping look more general than it is.

**Recommendation / code-judo move**

- Move the runtime connector state model and pure mappings into a neutral `src/lib/connector-state.ts` (or move all atoms into the feature and keep `client-runtime` free of web state). `lib` should never import from `features/`.
- Make `describeConnectorFailure` an exhaustive `switch (error._tag)` (or schema match) with a `never` guard, and remove the duplicate fallback branch. Remove `"unexpected-error"` or introduce the actual boundary that can produce it.
- Derive a single per-status `StatusPresentation` table (badge label/variant/title/description plus allowed actions/button labels) keyed by `ConnectorState["status"]`, or put the capability predicates in one small helper next to the state model. The component should render from that descriptor instead of re-deriving `canRetry`/`canCheck`/`canDisconnect` and disjoint state checks in JSX. This deletes parallel switches and makes adding a state a compile-time exhaustiveness exercise in one place.

### 4. [Medium-High] The handoff/credential contract is split across CLI and client-runtime, with duplicated validation and a silent-save invariant hole

**Location**

- `apps/server/src/cli.ts:60-77` (CLI serializer for `/connect#token=...&port=...`).
- `packages/client-runtime/src/connector/connection.ts:87-169` (manual fragment parser; repeated `malformed-fragment` failure construction at `:90-150`; manual port regex plus second numeric validation at `:156-166`).
- `packages/client-runtime/src/connector/credentials.ts:3-36` (token regex, port validation, unused `DefaultConnectorPort`, `ConnectorHost`).
- `packages/client-runtime/src/connector/storage.ts:37-77` (`StoredConnection` schema + repeated validation in `decodeStoredConnection`), `:122-128` (`save` silently returns on invalid credentials).
- `packages/client-runtime/src/connector/connection.ts:260-265` (`connect` calls `storage.save` and then unconditionally sets connected state).
- `apps/server/src/config.ts:4-7,19-22` vs `packages/client-runtime/src/connector/credentials.ts:3,33` vs `apps/web/src/lib/security-headers.ts:14-24` (duplicated loopback/default-port/dev-origin constants).

**Problem**

The handoff fragment is a contract between the CLI producer and the browser consumer, but its encoder lives in `apps/server` and its decoder lives in `packages/client-runtime`, with duplicate token/port rules and duplicated default values in a third place (`apps/web`). `parseConnectorFragment` also has five separate returns for the same malformed error and validates the port twice (regex, then `Number` + `isValidConnectorPort`).

Separately, `makeConnectorStorage.save` silently ignores invalid credentials, while `ConnectorConnection.connect` still sets `stateRef` to `connected`. Since `ConnectorCredentials` is a plain interface, the public `connect` method can accept values that violate the token/port invariants and report a connected state that is not persisted and will not survive reload. Tests only exercise valid inputs, so the silent path is invisible.

**Why it matters**

Drift between CLI handoff encoding, browser parsing, storage validation, and server origin/port defaults breaks the entire browser-to-loopback flow in ways that unit tests in one package may not catch. The silent save branch hides a real invariant violation in the client-runtime boundary.

**Recommendation / code-judo move**

Own connector credentials and the handoff format in `@opencode-bazook/contracts` (or one shared pure module re-exported by it):

- Define an Effect Schema for credentials (token pattern, integer port 1..65535, defaults/host constants) and a fragment encode/decode codec (or explicit `encodeConnectorFragment` / `decodeConnectorFragment`). CLI imports the encoder and defaults; client-runtime imports the decoder and schema; server config/security headers import the shared loopback/dev-origin constants so CORS, CSP, and CLI defaults cannot diverge.
- Make storage use the same schema and have `save` either return a typed Result/failure or be an internal step guarded by decoded credentials. `connect` should reject invalid credentials (or accept only a branded/validated type). Remove the redundant `Number`/range check in the parser if the shared schema already owns it.
- Collapse repeated failure construction in the parser with a local `malformed()` helper, and update tests to assert the shared codec boundary.

### 5. [Medium] Dead parallel Bearer parsing and an over-exposed token service in server auth

**Location**

- `apps/server/src/auth/token.ts:6-23` (`parseBearerHeader`).
- `apps/server/src/auth/token.ts:53-62` (`verifyBearerHeader`).
- `apps/server/src/auth/token.ts:38-51` (`verifyCredential` trims and rejects whitespace, repeating the strict header parser's invariants).
- `apps/server/src/auth/token.ts:64-77` (`ConnectorTokenService` exposes `token` in addition to `verify`).
- `apps/server/src/auth/middleware.ts:11-29` (production bearer path receives `credential` from `HttpApiSecurity.bearer` and only calls `tokens.verify`).
- `apps/server/test/token.test.ts:43-109` (tests `parseBearerHeader`/`verifyBearerHeader` directly).

**Problem**

`parseBearerHeader` and `verifyBearerHeader` have no production caller: the HTTP auth middleware receives an already-extracted `credential` from Effect's `HttpApiSecurity.bearer` middleware and calls `verifyCredential` through the token service. The local strict-Bearer parser is tested in isolation but does not gate real requests, creating a parallel auth implementation and false confidence in the wrong boundary. The token service also exposes the raw `Redacted` token even though the server runtime only needs `verify`; production token generation already happens in `cli.ts`.

**Why it matters**

Two header parsing paths can disagree without any test failing, and the unused path is exactly the security-sensitive parser described by the ADR. Exposing the token getter widens the service surface and encourages future code to read the token instead of going through verification.

**Recommendation / code-judo move**

Pick one boundary and delete the other:

- If Effect's `HttpApiSecurity.bearer` extraction is the canonical parser, delete `parseBearerHeader`/`verifyBearerHeader` and their unit-only tests, keeping end-to-end malformed-header coverage in `auth.test.ts`/`security.test.ts`.
- If the ADR's strict parser is required, invoke those helpers at the actual request boundary instead of relying on Effect's extraction, and test through the HTTP layer.
- Reduce `ConnectorTokenService` to `{ readonly verify: (credential) => boolean }`, holding the expected token in the closure. Keep `generateToken`/`makeConnectorToken` as the construction boundary; drop the unused `token` field (and update the token service test accordingly).

### 6. [Medium] Client HTTP layer applies the same timeout twice and keeps an internal token-service layer that adds no behavior

**Location**

- `packages/client-runtime/src/connector/http.ts:63-78` (`ConnectorToken` service and `layerConnectorAuth`).
- `packages/client-runtime/src/connector/http.ts:151-212` (`ConnectorHttpOptions`, `layerConnectorHttp`).
- `packages/client-runtime/src/connector/http.ts:190-191` (`HttpClient.timeout(baseClient, timeout)`).
- `packages/client-runtime/src/connector/http.ts:200-203` (`Effect.timeoutOrElse({ duration: timeout, ... })`).
- `packages/client-runtime/src/connector/http.ts:169-178` (conditional fetch context layer).

**Problem**

The same timeout duration is applied inside the transformed HTTP client and again as an outer Effect timeout. Timeout classification depends on which mechanism fires first, and two failure paths map to `ConnectorTimeout`. `ConnectorToken` exists only to pass `options.token` into the layer-local auth middleware; it is another Context service + layer pair for a value already captured by `layerConnectorHttp`.

**Why it matters**

Two timeout policies on one request are harder to reason about and can produce different error shapes depending on request phase; the extra token service is indirection without a consumer outside this factory. Each internal layer/service adds debugging surface to a small client runtime.

**Recommendation / code-judo move**

Keep one timeout boundary (verify whether `HttpClient.timeout` covers response decode; if so delete the outer `Effect.timeoutOrElse`, otherwise remove the inner transform timeout and rely on the outer one), and make the auth middleware a closure over the token: `const layerConnectorAuth = (token: Redacted.Redacted<string>) => HttpApiMiddleware.layerClient(...)`. Delete the client-side `ConnectorToken` service. The fetch context becomes a single `Layer.mergeAll(requestInitLayer, options.fetch ? Layer.succeed(...) : Layer.empty)` or an equivalent short helper.

## Lower-Priority Notes

- **Unreachable normalization branch:** `apps/server/src/config.ts:44` already rejects any value containing `*`, making `:65` (`url.origin.includes("*")`) unreachable. Remove the dead branch.
- **Unused config projection:** `ConnectorConfigService.devOrigins` (`apps/server/src/config.ts:96,110,116`) is exposed but no consumer reads it; `allowedOrigins` already contains the deduplicated set. Drop the field from the service contract unless a caller is about to use it.
- **Thin contract alias:** `packages/contracts/src/connectorHttp.ts:33` exports `ConnectorApi = Api`. No implementation uses the alias; pick one name to avoid two contract entrypoints.
- **Unused contract-like defaults:** `DefaultConnectorPort` in `packages/client-runtime/src/connector/credentials.ts:3` has no consumer. Move it to the shared credential contract (finding 4) or delete it.
- **Hardcoded loopback URL in UI:** `apps/web/src/features/connector/ConnectorConnectPage.tsx:75` and `:171` hardcode `http://127.0.0.1` instead of using `connectorBaseUrl(port)`. Use the canonical helper from client-runtime.
- **Duplicate error formatting / repeated phrasing:** `apps/server/src/cli.ts:187` and `:234` repeat `error instanceof Error ? error.message : String(error)`; extract one `errorMessage` helper. `ConnectorConnectPage.tsx:28-32` repeats the same "Run the Local connector again..." sentence in three fragment-error cases; use a single template/table entry.
- **Unused/opaque auth principal field:** `packages/contracts/src/auth.ts:20-23` and `apps/server/src/auth/middleware.ts:24-26` carry `scope: "local-browser"`, but no code reads it. If it only exists for future scopes, keep it minimal or defer the field; if `yield* ConnectorPrincipal` in `server.ts:36-54` is solely a type-level requirement to force middleware wiring, document that or let the contract provide the enforcement directly.
- **Test/script helper duplication:** `getFreePort` is copied between `apps/server/test/port.test.ts:9-29` and `apps/server/scripts/smoke-packed-bin.ts:45-65`; `createOutput` is duplicated between `apps/server/test/cli.test.ts:18-29` and `apps/server/test/consent-clack.test.ts:8-19`; `makeFakeStorage` is copied between `packages/client-runtime/test/connection.test.ts:18-40` and `packages/client-runtime/test/storage.test.ts:17-36`. Extract shared test helpers and split the 345-line smoke script into phases (`verifyPackedMetadata`, `verifyInstalledBin`, `verifyHandoff`) so the next packaging check does not grow the monolith.
- **Runtime global guards:** `packages/client-runtime/src/connector/connection.ts:171-224` and `packages/client-runtime/src/connector/storage.ts:35-58` build manual type guards around `readGlobal` results. If more browser globals are added, centralize them in the browser adapter instead of repeating guards per module.
