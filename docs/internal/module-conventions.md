# Internal module conventions

Rules for module shape, error boundaries, shared contracts, and package entrypoints. Deployment behavior lives in [architecture](../architecture.md), operations in the [runbook](../runbook.md), and domain terms in [GLOSSARY.md](../../GLOSSARY.md).

## Module ownership and splitting

- Organize code by domain and concern. Server domains live under `apps/server/src/{auth,aws,deployments,http}`, infra under `packages/infra/lib/{app,config,deployment,network,stack,user-data}`, and web features under `apps/web/src/features/<feature>` with shared client helpers under `apps/web/src/lib`.
- One module owns one reason to change. Split a module when it mixes transport or I/O with domain state or pure logic, wraps a third-party or AWS API, or grows a separable helper set. Keep a domain's types, errors, and pure rules next to that domain.
  - The deployment domain is a concrete split: `service.ts` owns the registry, locks, event sequencing, and phase state machine; `cdk-toolkit.ts` is the Toolkit facade; `toolkit-io.ts` owns Toolkit callbacks and options; `cloudformation.ts` owns CloudFormation calls; `ec2.ts` owns the EC2 client; `request.ts`, `identity.ts`, `events.ts`, and `password-reveal.ts` own pure request, identity, event, and reveal rules.
  - HTTP transport stays thin: handlers in `apps/server/src/server.ts` decode input, call a service, and map errors through `http/errors.ts`. Locks, retries, sequencing, sanitization, and state transitions belong in the domain service.
  - Process and terminal APIs stay at application edges. The CLI entry and `apps/server/src/auth/terminal-*.ts` own Node streams and process interaction; Effect server services and layers never import them. Browser globals and transport stay in `packages/client-runtime` or `apps/web/src/lib`, not in feature components.
- Do not add a generic `utils` or `lib` workspace package. Shared pure contracts, parsing, and encoding go in `packages/contracts`; browser-safe Effect runtime and transport primitives go in `packages/client-runtime`; app-local helpers stay beside their owning feature or module. Add another shared package only when a real shared runtime boundary emerges, not in anticipation.
- Keep new third-party dependencies in the root `pnpm-workspace.yaml` catalog and reference them as `catalog:`.

## Error boundaries

- Domain modules define typed failures as `Schema.TaggedError` values in their domain folder and return them in the Effect error channel. Server deployment errors live in `apps/server/src/deployments/errors.ts` (`DeploymentNotFound`, `DeploymentInvalidRequest`, `DeploymentConflict`, `RevealUnavailable`).
- Wire errors live in `packages/contracts` as `Schema.TaggedError` values with safe fields and `httpApiStatus` where HTTP status is part of the contract (`ConnectorInvalidRequest`, `ConnectorNotFound`, `ConnectorConflict`, `ConnectorPasswordRevealUnavailable`, and the auth errors).
- Map domain errors to connector/HTTP errors only at the transport boundary (`apps/server/src/http/errors.ts` and the handlers in `apps/server/src/server.ts`). Domain services return domain errors and do not construct connector HTTP errors or encode HTTP statuses; shared non-secret reason enums may come from contracts.
- Map failures where their context is known. Preserve declared domain errors through `Effect.mapError`, and let the request failure layer turn defects into a redacted `ConnectorInternalError` with a logged error ref. Error messages, events, snapshots, and logs carry safe values only: never bearer tokens, AWS credentials, Secrets parameter values, generated passwords, or raw causes. Use `redaction.ts`, `http/logging.ts`, and `http/failed-request.ts`.

## Schema and contract naming

- `packages/contracts` owns the canonical browser-safe schemas. Struct schemas use a PascalCase schema value plus a same-name interface:

  ```ts
  export interface DeploymentRequest extends Schema.Schema.Type<typeof DeploymentRequest> {}
  export const DeploymentRequest = Schema.Struct({ ... }).annotate({
    identifier: "Connector.DeploymentRequest",
  });
  ```

- Literal unions, scalar contracts, and lists use a PascalCase schema value plus a `typeof X.Type` type alias (for example `DeploymentStatus`, `DeploymentPhase`, `ConnectorConflictKind`). Closed string sets use `Schema.Literals`.
- Annotate exported wire schemas and literals with stable domain-qualified identifiers: `.annotate({ identifier: "Connector.<Name>" })`. Reusable exported deployment field schemas use descriptive `*Schema` names (`HostnameSchema`, `HostedZoneIdSchema`, `RegionSchema`); private regexes stay module-private (`*Pattern`).
- Export one canonical schema identity per contract. Consumers import canonical values and types directly from `@opencode-bazook/contracts`; do not create duplicate schemas, aliases such as `FooSchema` for a `Foo` contract, or wrapper types that hide the canonical schema.
- Contract error classes use their tag as their class name; connector wire errors use the `Connector*` prefix. Client-only parsing errors such as `ConnectorFragmentError` and `InvalidConnectorPort` omit `httpApiStatus` because they never cross the HTTP boundary.

## Imports and explicit entrypoints

- Relative imports include explicit file extensions: `.ts` or `.tsx`. Web has only the `#/*` path alias (no `@/*`).
- Import non-core Effect modules from their explicit subpaths (`effect/http`, `effect/http-api`, `effect/process`, `effect/reactivity`, `effect/testing`); core values come from `effect`.
- Import workspace packages by package name through their declared entrypoint. Never use `apps/`, `packages/`, absolute, or `file:` import paths, and never reach into another package with a relative path.
- `packages/contracts` and `packages/client-runtime` export only their root barrel (`"."`); add new modules to their `src/index.ts`. `packages/infra` declares its explicit public subpaths (`"."`, `"./default-context"`, `"./assets"`); add an explicit export there rather than exposing internals. `apps/server` is a bin-only published package with no package `exports` entry. `apps/web` is an application and is never imported by another workspace package.
- `packages/contracts/test/import-boundaries.test.ts` enforces source imports and exact workspace dependency sections. Update the test and package manifests together when a package boundary, import, or workspace dependency changes.
