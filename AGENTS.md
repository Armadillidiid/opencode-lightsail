Deploys OpenCode to a remote AWS instance, plus a local connector CLI and hosted web app.

## Workspace boundaries

- Dependency direction: `packages/contracts` <- `packages/client-runtime` <- `apps/web`; `packages/contracts` -> `apps/server`; `packages/infra` -> `apps/server` build. `packages/infra` imports no workspace package; `apps/web` never imports `apps/server`; `apps/server` never imports `apps/web` or `client-runtime`.
- No generic util/lib workspace package: shared pure contracts, parsing, and encoding belong in `packages/contracts`; browser-safe Effect runtime and transport primitives belong in `packages/client-runtime`; app-local helpers stay beside their owning feature or module. Add another shared package only when a real shared runtime boundary emerges.
- `packages/contracts/test/import-boundaries.test.ts` hardcodes allowed source imports and exact workspace dependency sections per package. Pure unit tests for pure modules live beside their source as `*.test.ts` and are scanned with explicit test-only import allowances; integration, HTTP, CDK, fixture, and helper tests stay under package `test/` directories. Update it when changing package imports/dependencies.
- Add new third-party dependencies to the root `pnpm-workspace.yaml` catalog and reference them as `catalog:`.

## Toolchain quirks

- Effect v4 is used throughout. `.opencode/skills/effect/SKILL.md` is the repo convention skill; `.opencode/references/effect` is a gitignored Effect source clone — verify Effect APIs there, not memory. Tests use `@effect/vitest` `layer`/`it.effect`/`it.live` with explicit layers.
- Imports must include explicit file extensions: `.ts`/`.tsx` (e.g. `#/components/ui/button.tsx`). `tsconfig.base.json` enables `verbatimModuleSyntax`, `erasableSyntaxOnly`, strict checks. `oxlint --type-aware` forbids `any` and all type assertions (`as`), unchecked casts, and floating promises. Format with `oxfmt` (double quotes, 80 cols, trailing commas); `AGENTS.md` is format-ignored.
- Web uses only the `#/*` alias (no `@/*`) and `#/` imports resolve to `apps/web/src`. `apps/web/src/routeTree.gen.ts` is generated and committed: edit routes in `src/routes/`, then run `generate-routes`; never hand-edit it.
- Web security headers have one source of truth: `apps/web/src/lib/security-headers.ts` (also fed by `CONNECTOR_DEV_ORIGINS` via `apps/web/web-security-config.ts`). CSP changes must stay compatible with the build's inline-script/header verification tests; production hosts must emit the same headers from that function.
- Server build externalizes every runtime dependency from `apps/server/package.json` and bundles private workspace packages (`contracts`, `infra`) from devDependencies. Declare anything imported at runtime in `dependencies`; the build copies `packages/infra/assets` to `dist/infra/assets`, and the CLI version comes from `apps/server/package.json`.
- Keep `DeploymentRequest` in `packages/contracts` and infra's `configSchema`/`loadConfig` (`packages/infra/lib/config/`) in parity for all shared request fields: `apps/server/test/deployment-contract-parity.test.ts` asserts identical accept/reject behavior. Exception: `deploymentId` is infra-only config (required lowercase UUID) injected by the server/CLI, never a `DeploymentRequest` field; the contract omits and rejects it, and the parity test covers that asymmetry explicitly. Cross-field rules (e.g. tailscale requires `tailscaleHostname`, rejects `tlsMode=http`/`dnsMode=route53`) live in infra config, not the contract.
- CDK synth runs an EC2 network resolver and SSM AMI lookup at synthesis time (requires AWS credentials in real `synth`/`deploy`; tests mock them). Stack creates no VPC resources. Changing anything that alters rendered bootstrap asset/UserData replaces the EC2 instance; `packages/infra/assets/*` are read by `packages/infra/lib/user-data/` renderers (`render.ts` for bootstrap/Tailscale and `stub.ts` for the EC2 UserData stub) and shell-tested.
- Local connector binds `127.0.0.1` only and enforces exact Origin allowlists; `CONNECTOR_WEB_ORIGIN`/`CONNECTOR_DEV_ORIGINS` are shared with web CSP. Keep secrets out of CDK context, templates, user data, outputs, deployment events, and logs (connector redacts tokens/AWS keys; deployment POST never accepts credentials).

## Docs and domain

- Deployment/architecture reference: `docs/architecture.md`, `docs/runbook.md`, `README.md`; use `docs/agents/domain.md` for glossary/ADR workflow.
- Internal module, error-boundary, schema, import, and test conventions: `docs/internal/module-conventions.md` and `docs/internal/testing.md`. Package-local invariants: `apps/server/AGENTS.md` and `packages/contracts/AGENTS.md`.
- Web package specifics (aliases, shadcn/Base UI structure, header verification): `apps/web/README.md`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`.
