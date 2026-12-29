# Testing conventions

Rules for where tests live, how Effect tests run, and how tests wait for background work. Module and boundary rules live in [module conventions](module-conventions.md).

## Placement and naming

- Each workspace owns a package-root `test/` directory, except web unit tests which sit beside their source. The root Vitest config includes `**/*.test.ts` and excludes `node_modules`, `cdk.out`, and `.opencode/references`. Vitest uses the Node environment with a single 120-second per-test ceiling.
- `apps/server/test/<topic>.test.ts` holds server behavior tests. Reusable fakes, fixtures, and builders live in `apps/server/test/helpers/` (for example `helpers/deployment.ts`, `helpers/cli.ts`) or `test/fixtures/`; helpers do not contain `*.test.ts` files.
- `packages/contracts/test/<module>.test.ts` covers shared schemas and contracts. `packages/client-runtime/test/<module>.test.ts` covers browser-safe runtime primitives. `packages/infra/test/` is organized by area (`app/`, `assets/`, `config/`, `network/`, `stack/`, `user-data/`, `scripts/`) with shared fixtures and fakes in `test/helpers.ts`, `test/helpers/`, or beside the suite.
- Web unit tests are colocated `*.test.ts` files beside their source in `src/features/`, `src/lib/`, and `src/components/`. Build and production-host checks live in `apps/web/test/`.
- Prefer adding cases to the existing test file or table that covers the module or behavior instead of creating a parallel file for one assertion.

## Effect tests and explicit layers

- Use `@effect/vitest` `layer`, `it.effect`, and `it.live`; see `apps/server/test/health.test.ts` and `apps/server/test/deployment-service.test.ts` for local patterns. Provide explicit test layers and keep dependency construction visible in the test.
- Exercise real domain services and layers with fakes only at external seams: for example `Layer.succeed(CdkToolkit, ...)` and `Layer.succeed(SsmSecrets, ...)` in `apps/server/test/helpers/deployment.ts`, and injected clients in `packages/infra/test/network/`. Do not mock the logic under test.
- Use `it.effect` for deterministic in-memory Effect logic and layers. Use `it.live` for live platform behavior: HTTP servers and raw sockets, filesystem access, child processes, real time, and background deployment fibers. Deployment service and HTTP tests that submit asynchronous work use `it.live`.
- Scope resources with `Effect.scoped`, scoped layers, or test finalizers so fibers, servers, sockets, temporary directories, and global state are released when each test ends.

## Waiting for work

- Wait on observable state through a bounded helper instead of bare sleeps or unbounded loops. Server deployment tests use `waitForSnapshot` and `waitForTerminal` in `apps/server/test/helpers/deployment.ts` (the HTTP suite has local equivalents): poll the snapshot with a small interval, cap attempts, and fail with a clear timeout error.
- Prefer an explicit completion signal (`Deferred`, queue item, or callback) when the code under test exposes one. When only polling is available, use or extend a shared bounded helper rather than duplicating ad hoc `Effect.sleep` loops.
- Keep the global test timeout as the ceiling; do not add per-test timeout overrides or retries to mask flakiness. Fix the synchronization instead.

## Coverage expectations

- Test behavior at the lowest layer that can catch the regression: pure rules and schema decode/encode in module tests, HTTP and security boundaries at the middleware/handler layer, AWS/CDK adapters through injected fakes, and shell assets through `packages/infra/test/assets/`.
- `apps/server/test/deployment-contract-parity.test.ts` asserts that contract `DeploymentRequest` and infra `configSchema`/`loadConfig` accept and reject the same shared fields (with `deploymentId` infra-only). Update it with any request/config validation change.
- `packages/contracts/test/import-boundaries.test.ts` enforces package imports and workspace dependency sections; update it alongside manifest or import changes.
- Web logic, presentation, and atom interactions are covered by colocated unit tests; production security headers are verified against built output by `apps/web/test/production-headers.test.ts` and the build's header verification script.
