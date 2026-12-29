# Deployment form and deployment progress

First iteration of the authenticated app: replace the placeholder with a multi-step Deployment form backed by the Local connector, then show deployment progress. The form is one client-side workflow that validates into one `DeploymentRequest` and submits it once; the steps are only an end-user presentation.

**Status update (2026-12-29):** Per-Deployment stacks are implemented per [ADR 0006](../adr/0006-one-stack-per-deployment.md). The form no longer accepts or sends `stackId` (the connector generates `deploymentId` and exposes the stack name as `stackId`); the Review step says each Deployment creates its own stack and shows `/opencode-bazook/<deploymentId>/secrets.env`.

## Terms

- **Deployment** and **Deployment event** are defined in [GLOSSARY.md](../../GLOSSARY.md).
- **Deployment form** is added to the glossary: ordered Client workflow collecting inputs for one Deployment; it never collects the OpenCode password.

## Decisions

### Form shape and navigation

- Replace the `AuthenticatedApp` placeholder at `/` with the Deployment form inside the existing authenticated shell/header.
- Four steps: **Size** → **Access** → **Region** → **Review & deploy**.
- Form state uses controlled/uncontrolled React state with Effect Schema validation; do **not** add a form library.
- Per-step validation gates Next; final Review decodes the assembled payload against `DeploymentRequest` before submit.
- Submit makes one `POST /deployments` request. No multi-request backend form state.
- On successful create, navigate to `/deployments/$id` behind the existing authenticated route guard and show progress from `getDeployment`.
- Fetch `/aws/identity` on load to show target account and default region.

### Step 1: Size

Use x86_64 preset cards only; infra currently supports amd64 and fixed 80 GiB root disk.

| Preset           | Instance type | vCPU | RAM   | Disk   | Notes                 |
| ---------------- | ------------- | ---- | ----- | ------ | --------------------- |
| Small            | `t3.small`    | 2    | 2 GiB | 80 GiB |                       |
| Medium (default) | `t3.medium`   | 2    | 4 GiB | 80 GiB | Default / recommended |
| Large            | `t3.large`    | 2    | 8 GiB | 80 GiB |                       |

- Card pattern borrowed from handoff: radio-like `button`, `aria-pressed`, default badge, monospace spec line, approximate hourly/monthly cost line, short rationale.
- Prices are static approximate us-east-1 estimates with an explicit note that prices vary by chosen region. Verify current pricing during implementation.
- Defer arm64/Graviton, variable disk, custom instance type, and live pricing lookup.

### Step 2: Access

- First iteration exposes **Caddy only**:
  - **HTTP** → `exposure=caddy`, `tlsMode=http`; URL uses public IP.
  - **Domain** → `exposure=caddy`, `tlsMode=auto`; requires hostname; optional Route 53 choice with hosted zone ID, otherwise manual DNS.
- **Tailscale is hidden/not offered in the first iteration.** Existing contracts/infra Tailscale support stays unchanged.
- Hide/default other infra fields: `instanceName` (`opencode-bazook`, display/tag only), `subnetId` (auto resolve), `recordName` (defaults to hostname). Do not send `stackId` (removed from `DeploymentRequest`); the connector generates `deploymentId` and each Deployment creates its own stack `OpenCodeBazook-<deploymentId>`. Advanced overrides deferred.

### Step 3: Region

- Region is optional. Default uses account identity `defaultRegion`.
- UI shows the account default and accepts an optional explicit region validated by the contract region pattern.

### Step 4: Review and deploy

- Show summary of size, exposure/domain/DNS, and region.
- OpenCode password is **always auto-generated** on first boot and stored in the Secrets parameter at `/opencode-bazook/<deploymentId>/secrets.env`; UI shows explanatory copy only. No password input, no password option, no password endpoint.
- Submit builds `DeploymentRequest` with only chosen fields; it sends neither `stackId` nor `deploymentId`. The connector generates a lowercase UUID `deploymentId` and exposes the generated `OpenCodeBazook-<deploymentId>` stack name as `stackId` on progress snapshots/summaries. No credentials or deprecated fields in the payload.
- Handle validation errors, active deployment conflict (409), and connector errors inline.

### Progress page

- `/deployments/$id` polls `getDeployment` (incremental `afterSeq`) and renders status, phase, generated `stackId` (`OpenCodeBazook-<deploymentId>`), events, error, and final outputs (including OpenCode URL).
- Protected route guard reuses `RequireConnectorSession`; losing the connector session returns to Connect gate.
- Expand `@opencode-bazook/client-runtime` connector client beyond `describe` to call existing endpoints: `awsIdentity`, `createDeployment`, `listDeployments`, `getDeployment`. Add matching client tests.

### Deprecations

- Mark `backupRetentionDays`, `bucketName`, and `opencodeVersion` deprecated in contracts/infra via comments/annotations only. Keep behavior and validation unchanged for now.
- Deployment form never sends these fields; rely on existing defaults (30 days retention, derived bucket, pinned OpenCode version).
- Full removal and "OpenCode latest always" bootstrap behavior are separate future infra work.

### Tailscale deferred discussion

Documented for future work, not implemented in this iteration:

- Existing Tailscale contracts and infra remain usable through manual CDK context.
- Discussed UI provisioning path: a separate authenticated connector secret endpoint accepting the Tailscale auth key, writing the SecureString at the derived path `/opencode-bazook/<deploymentId>/tailscale-auth-key` in the selected region with active identity credentials, then creating the deployment secret-first; key never enters `DeploymentRequest`, logs, or events.
- Preference is to revisit before enabling Tailscale UI and likely replace auth-key provisioning with Tailscale OAuth so prerequisites can be set up in the user's account on their behalf.

## Implementation slices

1. **Deprecation annotations**: mark the three deprecated fields in contract/infra comments/annotations; keep tests passing.
2. **Client runtime API**: add typed `awsIdentity`, `createDeployment`, `listDeployments`, `getDeployment` methods to connector HTTP/cache with tests.
3. **Deployment form**: presets, step components, state/validators with Effect Schema, request builder, identity fetch, tests.
4. **Progress route**: register `/deployments/$id`, regenerate `routeTree.gen.ts`, polling atoms/hook, event/output view, tests.
5. **Docs/verification**: update README/architecture/plan links as needed; run typecheck, lint, root tests, web build and header verification.

## Deferred / open questions

- Tailscale exposure UI and OAuth vs auth-key provisioning.
- Removal of deprecated fields and bootstrap "always latest" OpenCode version.
- Arm64 presets, variable root disk, custom instance type picker, live regional pricing.
- Cancellation of an in-flight Deployment; one-stack-per-Deployment, the Deployment list/details screens, and Deployment stack deletion are implemented per [ADR 0006](../adr/0006-one-stack-per-deployment.md).
