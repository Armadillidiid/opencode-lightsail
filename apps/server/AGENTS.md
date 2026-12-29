# Server package

`@opencode-bazook/server` is the published Local connector CLI (`opencode-bazook-connector` bin, `dist` files) with no package `exports` entry. Read root [AGENTS.md](../../AGENTS.md), [module conventions](../../docs/internal/module-conventions.md), and [testing conventions](../../docs/internal/testing.md) before changing it.

## Local layout and invariants

- `src/cli.ts` and `src/main.ts` are the CLI edge: argument parsing, consent, profile selection, AWS auth, browser launch, server startup, and connect handoff. `src/config.ts` owns connector env parsing (`PORT`, `CONNECTOR_WEB_ORIGIN`, `CONNECTOR_DEV_ORIGINS`) and resolved config; AWS credential/profile and terminal styling adapters own their own env reads. Domain services do not read `process.env`.
- Terminal interaction modules (`src/auth/terminal-prompts.ts`, `terminal-status.ts`, `terminal-style.ts`) wrap `@clack/prompts`, readline, and Node streams for the CLI only. Effect server services and layers never import them.
- `src/http/` owns transport and request hardening: `security.ts` implements Host, Origin, raw-target, request-site, CORS, and PNA gates; `failed-request.ts` owns schema/defect error responses and failure reporting; `logging.ts` provides redacted logging. Redacted error-response logging stays outermost and security checks run before routing and bearer auth.
- `src/deployments/` owns deployment domain logic. `service.ts` owns the in-memory registry, single-flight deployment/deletion locks, event sequencing, retention, and background fibers. `cdk-toolkit.ts`, `toolkit-io.ts`, `cloudformation.ts`, `ec2.ts`, and `ssm.ts` are adapter seams; keep Toolkit/AWS calls behind them so tests inject fakes. Domain errors live in `deployments/errors.ts`; map them to connector HTTP errors only in `http/errors.ts` and `server.ts`.
- Secrets stay out of logs, events, snapshots, summaries, errors, and argv. Internal deployment target fields (`region`, `profile`) and the in-memory password reveal slot never enter snapshots, summaries, events, or persisted state; reveal consumes the slot atomically. Use the redaction helpers rather than logging raw causes.
- Shared request/config parity with infra is enforced by `test/deployment-contract-parity.test.ts`: `DeploymentRequest` and infra's `configSchema`/`loadConfig` must accept and reject shared fields identically, while `deploymentId` stays infra-only and is injected by the server/CLI.
- Packaging: the build externalizes every runtime dependency in `package.json#dependencies` and bundles private workspace packages from `devDependencies`. Declare runtime imports in `dependencies`, keep `vite.build.config.ts` asset copying aligned with `packages/infra/assets`, and run `pnpm --filter @opencode-bazook/server run test:bin` after packaging or build-config changes.

## Local tests

- Server tests live in `test/<topic>.test.ts`; shared fakes and builders live in `test/helpers/`.
- Use explicit `@effect/vitest` layers. `it.live` is required for HTTP servers, raw sockets, child processes, and background deployment fibers; wait for deployment state through bounded helpers such as `waitForSnapshot` and `waitForTerminal` instead of ad hoc sleeps.
