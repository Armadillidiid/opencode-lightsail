# AWS CDK provisioning and deployment tracking

Add AWS CDK Toolkit Library provisioning to the Local connector: AWS profile selection and auth gating in the CLI, authenticated endpoints to start an asynchronous Deployment of the `OpenCodeBazook` stack and track its progress, and an endpoint exposing the active AWS identity. The CDK infrastructure app runs in-process inside the connector rather than shelling out to `cdk`.

This plan covers `packages/contracts`, a reusable refactor of `packages/infra`, `apps/server` runtime/CLI/HTTP changes, and docs. Web UI changes and cancel/destroy operations are separate follow-up plans.

## Terms

- **Deployment**: one tracked attempt by the Local connector to synthesize and deploy the `OpenCodeBazook` stack through the AWS CDK Toolkit Library. See [GLOSSARY.md](../../GLOSSARY.md).
- **Deployment event**: an ordered, timestamped progress message emitted during a Deployment. See [GLOSSARY.md](../../GLOSSARY.md).
- **Local connector**: the loopback process in `apps/server`. See [GLOSSARY.md](../../GLOSSARY.md).
- **Active AWS identity**: the resolved AWS profile (or default chain), STS caller account/ARN, and default region captured at CLI startup.

## Decisions

### CLI startup and AWS auth

- Startup order becomes: config load → consent → profile selection → AWS auth gate → token generation → server start/handoff.
- AWS auth is a hard gate after consent. If authentication fails, the server does not start, no token is generated, and no handoff is written. Exit code is non-zero.
- Add `--profile <name>` / `--profile=<name>` CLI flag. Profile precedence:
  - `--profile` flag.
  - Interactive TTY prompt after consent, before the auth check, with blank accepted as "AWS default chain". `--yes` skips only consent; on a TTY it does not skip the profile prompt. Passing `--profile` skips the prompt.
  - Non-interactive: `--profile`, otherwise default credential chain (which still honors `AWS_PROFILE`/`AWS_DEFAULT_PROFILE`).
- Do not persist profile selection. Selected profile is used for auth check, login, Toolkit SDK credentials, infra network resolution, and CloudFormation calls.
- Auth check runs `aws sts get-caller-identity` through a child process, adding `--profile <name>` when explicit. Parse `Account` and `Arn` from JSON output.
- On failed check:
  - If an explicit profile is missing from AWS config/credentials files, fail fast with a profile-not-found error; do not let `aws login` create/configure it.
  - If the profile is blank/default with no credentials, run `aws login`.
  - If an existing profile has missing/expired credentials, run `aws login [--profile <name>]`, except IAM Identity Center/SSO profiles (detected from `sso_start_url`, `sso_session`, `sso_account_id`, or `sso_role_name` in the profile/session config) use `aws sso login --profile <name>`.
  - Non-interactive terminals never run login; fail with actionable guidance.
  - Missing/unsupported AWS CLI v2 `aws login` support fails with upgrade guidance.
  - After login succeeds, re-run the check once; failure still aborts startup.
- All prompts, status, and login child stdout/stderr route to stderr so stdout remains only the two handoff lines. Never log or store AWS credential values.
- Cache the successful STS result and resolved profile for the connector lifetime. Expose it through authenticated `GET /aws/identity`:
  `{ profile: string | null, account: string, arn: string, defaultRegion: string }`.
  `profile` is `null` for the default chain. `defaultRegion` is resolved from `CDK_DEFAULT_REGION`, then `AWS_REGION`, else `eu-west-2`.

### Deployment model and API

- One stack `OpenCodeBazook` for this slice, but model future growth now: `stackId` is part of the contracts request/snapshot model, optional in requests with default `OpenCodeBazook`. The server rejects any other `stackId` with 400 until multi-stack support lands.
- Deployment `id` is a UUID. A Deployment is distinct from a CloudFormation stack; future versions may create one stack per Deployment.
- `POST /deployments`:
  - Request body is a flat JSON object accepting all existing infra context fields plus `region`: `hostname`, `instanceName`, `instanceType`, `opencodeVersion`, `dnsMode`, `hostedZoneId`, `tlsMode`, `recordName`, `bucketName`, `backupRetentionDays`, `exposure`, `tailscaleHostname`, `tailscaleAccess`, `tailscaleHttpsPort`, `tailscaleAuthKeyParameterName`, `subnetId`, `region`, `stackId`. All optional; `{}` uses infra defaults.
  - Reject unknown keys and any secret-like input (no AWS credentials, Tailscale key values, or OPENCODE secrets).
  - Validate with Effect Schema in `@opencode-bazook/contracts` for HTTP typing/errors, then validate again with infra's authoritative config schema in the deployment input adapter. Static schema failures return 400 immediately; network/credentials/CDK failures happen asynchronously inside the Deployment.
  - `region` overrides the identity default for that Deployment only; account always comes from the cached STS identity and is never accepted from the request.
  - Returns 202 with `{ id }`. If a Deployment is already queued/running, returns 409.
- `GET /deployments/:id`:
  - Query `afterSeq` is an optional non-negative integer.
  - Returns Deployment snapshot: `id`, `stackId`, `status`, `phase`, `createdAt`, `startedAt`, `finishedAt`, `lastSeq`, `truncated`, `events` (only events with `seq > afterSeq`), plus `outputs` on success or `error: { message, kind? }` on failure.
  - Unknown id returns 404.
- `GET /deployments` returns recent Deployment summaries (bounded by retention, newest first), without events or outputs.
- Status and phase:
  - `status`: `queued | running | succeeded | failed`
  - `phase`: `queued | bootstrapping | synthesizing | deploying | finalizing`
  - Terminal snapshots keep the last phase reached.
- Events: `{ seq, timestamp, level, message }`. `seq` increases from 1 per Deployment. Keep at most 1000 events per Deployment in memory; when older events are dropped set `truncated: true`. Truncate each message (4 KiB max) and apply secret redaction (bearer tokens, AWS keys/secret assignments, env secret lines). Synthetic lifecycle events mark phase transitions; Toolkit IoHost notifications are mapped to events. Never emit raw environment, credentials, or login command output into events.
- On success, fetch stack outputs from CloudFormation `DescribeStacks` and return `outputs: { PublicIp, BucketName, Hostname, InstanceName, OpenCodeUrl }`. Only mark `succeeded` after outputs are collected; if output collection fails, mark `failed` with an error noting deployment may have completed but outputs are unavailable.
- All new endpoints live in the existing auth-protected connector API groups (bearer middleware applies); `GET /health` remains unauthenticated. Add 404 and 409 typed error contracts alongside existing 400/401/403/500 errors.
- Concurrency/persistence:
  - One active Deployment per connector (queued/running); no queueing, second POST gets 409.
  - In-memory registry; retain the last 20 finished Deployments; active Deployment is never evicted.
  - No persistence or restart recovery. If the connector exits mid-deploy, CloudFormation may continue remotely, but after restart the connector has no job record.

### Toolkit and bootstrap integration

- Run CDK in-process with `@aws-cdk/toolkit-lib`:
  - `Toolkit` with `sdkConfig.baseCredentials = BaseCredentials.awsCliCompatible({ profile })` for an explicit profile, otherwise `BaseCredentials.awsCliCompatible()`.
  - Use `toolkit.fromAssemblyBuilder` with explicit account/region/config from the Deployment; set `clobberEnv: false` and avoid mutating `process.env`.
  - Use a custom `IoHost` adapter that maps notifications into Deployment events and answers requests with defaults/no prompts; deploy unattended with approval prompt behavior configured as never-approval/auto-approve consistent with consent.
  - Use a stack selector matching `stackId` and normal CDK deploy/rollback behavior.
- Auto-bootstrap:
  - Before deploy, check for the `CDKToolkit` CloudFormation stack in the target account/region.
  - Missing bootstrap stack: run Toolkit `bootstrap` for the target environment, reported as `phase=bootstrapping`, then continue to synth/deploy without creating a second Deployment.
  - Detect bootstrap from CloudFormation; if the check fails due to access/config errors, fail the Deployment in `bootstrapping` phase with the error. Bootstrap failure marks the Deployment failed and does not attempt deploy.
- Infra app refactor:
  - Extract a reusable app builder from `packages/infra/bin/app.ts` (for example `packages/infra/lib/app/build-app.ts` exporting `buildOpenCodeBazookApp`) with explicit inputs: resolved config/context, account/region environment, injected EC2 client (or client factory), injected assets directory, and stack output directory.
  - Refactor `loadConfig` to accept the environment explicitly instead of reading `process.env` directly. Refactor `resolveStackNetwork` to accept the injected EC2 client so the selected profile/region is honored. Keep defaults in `packages/infra/bin/app.ts` so existing `cdk synth/diff/deploy` commands keep working.
  - Pass the selected profile through AWS SDK credential provider (`fromNodeProviderChain({ profile })` or equivalent supporting SSO and `aws login` cache) for EC2 network resolution and CloudFormation calls. Verify credential compatibility with `aws login` for the installed SDK versions.
  - Thread an asset directory/reader through user-data rendering and bootstrap asset staging so assets can be loaded from the packaged server's `dist` directory instead of a source-relative path.
  - Include the infra `cdk.json` default feature-flag context in server-side synthesis context so in-process synth matches CLI synth behavior; request config merges on top.
- Packaging/build:
  - Add `@opencode-bazook/infra` as a server dev dependency (bundled by Vite) and expose its app-builder entry through package exports. Update workspace import-boundary tests and architecture dependency notes to allow this bundling direction.
  - Add runtime server dependencies for `@aws-cdk/toolkit-lib`, `aws-cdk-lib`, `constructs`, `zod`, `@aws-sdk/client-ec2`, `@aws-sdk/client-cloudformation`, and credential-provider package as needed, using pnpm catalog entries. These stay externalized in the server build.
  - Extend `apps/server/vite.build.config.ts` to copy `packages/infra/assets` into `apps/server/dist/infra/assets` (and bundle/copy infra default CDK context) and resolve the asset path from the packaged layout. Ensure the published package's `files: ["dist"]` plus runtime dependencies is sufficient; verify with `test:bin` and `test:bin:artifact`.

### Server architecture

- Add an Effect service boundary for AWS identity, deployment registry/runner, and a `CdkToolkit` adapter interface so tests inject fakes and never call AWS.
- Extend CLI `StartServerOptions` and `makeServerLiveForToken` to receive the resolved AWS identity (profile/account/ARN/defaultRegion). The server does not cache credentials; SDK/toolkit resolve credentials from the profile/default chain per operation.
- `DeploymentService` owns the in-memory registry, single-flight lock, event sequencing/truncation/redaction, bounded retention, and background Fiber lifecycle. Use Effect synchronization primitives; server shutdown interrupts active work cleanly. Bridge Toolkit IoHost callbacks into Effect event emission without blocking the request fiber.
- Separate the Toolkit adapter from the Deployment service so the service state machine can be tested with deterministic fake phases/events/errors.

## Implementation slices

### 1. Contracts

- Add `packages/contracts/src/aws.ts` with `AwsIdentity` schema.
- Add `packages/contracts/src/deployment.ts` with:
  - `DeploymentRequest`, `DeploymentStatus`, `DeploymentPhase`, `DeploymentEvent`, `DeploymentError`, `DeploymentOutputs`, `DeploymentSnapshot`, `DeploymentSummary`.
  - Runtime field constraints mirroring infra validation (enums, id patterns, ranges) while keeping infra validation final.
  - `DeploymentCreated` response and list/query schemas.
- Extend `errors.ts` with typed `ConnectorNotFound` (404) and `ConnectorConflict` (409) HTTP errors; reuse `ConnectorInvalidRequest` for 400.
- Add endpoints to the auth-protected connector HTTP API: `GET /aws/identity`, `POST /deployments` (202), `GET /deployments`, `GET /deployments/:id`.
- Export new modules from `packages/contracts/src/index.ts`; add contract/schema tests.

### 2. Infra refactor

- Add `buildOpenCodeBazookApp` usable by both the infra CDK bin and the server's Toolkit assembly builder; keep `packages/infra/bin/app.ts` behavior and existing CDK scripts unchanged from the operator's point of view.
- Inject environment/account/region, EC2 client, assets directory, context defaults, and app output directory explicitly.
- Update `loadConfig`, `resolveStackNetwork`, `readAsset`/rendering/staging call sites and tests; add tests proving injected profile/client/region and assets path are used and `process.env` is not required for server-side synthesis.

### 3. Server runtime and endpoints

- Add `apps/server/src/aws/`:
  - CLI-facing profile/auth/login helpers and injectable AWS CLI runner using Effect `ChildProcessSpawner`.
  - Profile config detection (existing profile check, SSO detection, AWS config file env overrides).
  - `AwsIdentity` Effect service and `GET /aws/identity` handler.
- Add `apps/server/src/deployments/`:
  - Deployment registry/state machine with single-flight, phases, events, truncation/redaction, retention, 404/409 behavior.
  - `CdkToolkit` adapter using `@aws-cdk/toolkit-lib`, in-process infra app builder, bootstrap check/run, deploy, CloudFormation output fetch.
  - Request → infra context adapter with static config validation mapping errors to 400.
  - HTTP handlers wired in `server.ts` and `ApiLive`.
- Update `apps/server/package.json`, catalog, tsconfig/vite build config, workspace boundary test, and `makeServerLiveForToken` to take AWS identity.
- Tests:
  - In-process `HttpApiTest` coverage for all endpoints, auth enforcement, 400/404/409, cursor polling, redacted/truncated events, outputs/error snapshots.
  - Deployment service tests with fake Toolkit adapter covering phase transitions, bootstrap failure, synth/deploy failure, output failure, concurrent POST, retention, and event cap.
  - Toolkit adapter unit tests for profile credential wiring and IoHost/event mapping without real AWS calls.
  - Request validation tests for unknown keys, secret rejection, stackId restriction, region defaulting, and all-optional defaults.

### 4. CLI profile and auth flow

- Extend `apps/server/src/cli.ts`:
  - Parse `--profile` / `--profile=`; update `cliUsage`.
  - Insert profile selection and auth gate between consent and token generation.
  - Route all prompts/status/login output to stderr; preserve exact stdout handoff.
  - Pass cached AWS identity into `StartServerOptions`.
- Add terminal prompt helper for profile selection in `apps/server/src/auth/consent.ts` (clack text prompt for TTY; no prompt non-interactive) and terminal-boundary tests.
- Add tests for `--profile` parsing/precedence, interactive vs non-interactive profile behavior, auth success, login success+recheck, login failure, SSO command selection, missing explicit profile fail-fast, missing AWS CLI, no token/server start on failure, and stdout cleanliness.

### 5. Docs and verification

- Update `docs/architecture.md` with Local connector toolkit boundary, deployment endpoints/state model, auth gate, packaging/assets layout, and dependency direction. Mention future SSE and multi-stack plan.
- Update `README.md` usage for `--profile`, AWS login gate, and new endpoints if appropriate.
- Add a manual verification note for a sandbox AWS account (bootstrapped and fresh/unbootstrapped) covering deploy lifecycle, outputs, and failure paths; do not put real AWS integration tests in default CI.
- Run repository validation gates:

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm --filter @opencode-bazook/server run build
pnpm --filter @opencode-bazook/server run test:bin
pnpm --filter @opencode-bazook/server run test:bin:artifact
pnpm --filter @opencode-bazook/infra run synth
```

## Expected files

New:

- `docs/plans/aws-cdk-provisioning.md` (this plan)
- `packages/contracts/src/aws.ts`
- `packages/contracts/src/deployment.ts`
- `packages/infra/lib/app/build-app.ts` (or equivalent reusable app builder)
- `apps/server/src/aws/` (identity, auth check/login, profile config, CLI runner)
- `apps/server/src/deployments/` (service, Toolkit adapter, request adapter, HTTP handlers)
- Tests for contracts, infra builder, deployment service/HTTP/CLI/auth.

Modified:

- `GLOSSARY.md` (Deployment and Deployment event already added)
- `docs/architecture.md`, `README.md`
- `packages/contracts/src/errors.ts`, `connectorHttp.ts`, `index.ts`
- `packages/infra/bin/app.ts`, `packages/infra/lib/config/load-config.ts`, `packages/infra/lib/network/resolve-network.ts`, `packages/infra/lib/user-data/*`, `packages/infra/package.json`
- `apps/server/src/cli.ts`, `server.ts`, `auth/consent.ts`, new AWS/deployment modules
- `apps/server/package.json`, `vite.build.config.ts`, `tsconfig.json` if needed
- `pnpm-workspace.yaml`, `pnpm-lock.yaml`
- `packages/contracts/test/import-boundaries.test.ts`

## Deferred / future work

- **SSE tracking (documented for later)**: add authenticated `GET /deployments/:id/events` streaming the same Deployment event model with `afterSeq` / `Last-Event-ID` replay, heartbeats, and reconnect guidance. Polling remains the fallback; SSE is not implemented in this slice.
- **One stack per Deployment**: remove the `OpenCodeBazook`-only restriction, define stack naming/IDs, listing across stacks, per-stack concurrency, and deployment/stack relationship in contracts.
- **Cancel, rollback, and destroy** endpoints and behavior.
- **Frontend provisioning/tracking UI** in `apps/web`.
- **Restart recovery** or CloudFormation state discovery for Deployments interrupted by connector exit.
- **Persistent Deployment history** if needed beyond in-memory retained jobs.
