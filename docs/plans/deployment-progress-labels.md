# Friendly Deployment progress labels

Show one user-facing progress label derived from `status` and `phase` instead of exposing raw phase names in primary UI. The Connector API and Deployment lifecycle stay unchanged.

## Problem

The frontend currently renders both Deployment `status` and `phase` in the list and details views, including raw enum values. A completed Deployment can show `Status: Succeeded` next to `Current phase: Finalizing (finalizing)`. `finalizing` is only the last pipeline stage reached (output retrieval after stack completion), not a terminal state, so the UI reads as stuck or contradictory. Phase names and raw identifiers are Connector internals; end users need the Deployment outcome or current activity.

## Decisions

- **One derived progress label.** Web maps `(status, phase)` to one label and badge variant. Every primary progress surface (list rows, details header badge, details summary) uses it.
- **Status owns terminal outcome.** `succeeded` always renders `Ready` and `failed` always renders `Failed`, regardless of retained final `phase`. Polling, deletion eligibility, and reveal logic keep using the wire `status`.
- **Phase is internal.** Raw phase labels and parenthesized enum values are removed from primary UI. `status` and `phase` remain on Connector contracts, snapshots, summaries, and events for diagnostics and API consumers.
- **No Contract or server change.** No new phase or status value is added.

### Label and badge mapping

| `status`    | `phase`         | Label                 | Badge variant |
| ----------- | --------------- | --------------------- | ------------- |
| `queued`    | any             | Queued                | `secondary`   |
| `running`   | `queued`        | Starting up           | `secondary`   |
| `running`   | `bootstrapping` | Preparing AWS account | `secondary`   |
| `running`   | `synthesizing`  | Preparing deployment  | `secondary`   |
| `running`   | `deploying`     | Creating your server  | `secondary`   |
| `running`   | `finalizing`    | Finishing up          | `secondary`   |
| `succeeded` | any             | Ready                 | `default`     |
| `failed`    | any             | Failed                | `destructive` |

`running` + `queued` is a real short-lived state: starting the runner sets `status = running` before the first phase callback.

### Failure context

Replace the raw `Failure stage: <kind>` line in the failure alert with a friendly context derived from `error.kind`; keep the sanitized error message and alert title.

| `error.kind` | Friendly context                                                 |
| ------------ | ---------------------------------------------------------------- |
| `bootstrap`  | Failed while preparing the AWS account.                          |
| `synth`      | Failed while preparing the deployment.                           |
| `deploy`     | Failed while creating your server.                               |
| `outputs`    | Your server was created, but its details could not be retrieved. |
| `delete`     | Failed while removing the deployment.                            |

Omit the context line when `error.kind` is absent.

## Implementation

### Web presentation

- `apps/web/src/features/deployments/deployment-presentation.ts`: remove `deploymentStatusLabel` and `deploymentPhaseLabel`. Add the derived progress function taking `(status, phase)` and returning `{ label, variant }`, plus a failure context function for `DeploymentErrorKind`. Use exhaustive typed switches; no type assertions.
- `apps/web/src/features/deployments/DeploymentListView.tsx`: show one derived progress Badge per row. Remove the separate phase text and raw parenthesized phase. Keep deletion badges unchanged.
- `apps/web/src/features/deployments/DeploymentProgressView.tsx`: header Badge uses the derived label and variant instead of raw `snapshot.status`.
- `apps/web/src/features/deployments/components/DeploymentProgressSummary.tsx`: replace the `Status` and `Current phase` summary items with one `Progress` item using the derived label. Keep stack, timestamps, last event, and event count.
- `apps/web/src/features/deployments/components/DeploymentProgressDetails.tsx`: show friendly failure context instead of raw `Failure stage`.

### Tests

- `deployment-presentation.test.ts`: cover every status/phase mapping and badge variant, including `running` + `queued`; cover every failure kind and absent kind.
- `deployment-list-ui.test.ts`: assert derived labels (`Ready`, `Failed`, `Creating your server`, etc.) and absence of raw phase text such as `Finalizing` and `(finalizing)`.
- `deployment-progress.test.ts` and `components/deployment-ui.test.ts`: assert `Ready` for `succeeded` + `finalizing`, `Finishing up` for `running` + `finalizing`, friendly failure context, and no `Current phase` or raw enum output.
- Update any remaining assertions that expect the old labels.

### Documentation

- `GLOSSARY.md`: Deployment list and details describe user-facing progress labels; raw `status`/`phase` remain API concepts.
- `docs/architecture.md`: note that the web derives one progress label from `status` and `phase`; Connector snapshot and summary fields are unchanged.
- `README.md` and `docs/runbook.md`: update UI descriptions from "shows status, phase" / "live phase" to user-facing progress; keep operator-facing phases and API details in runbook technical sections.

## Out of scope

- Connector contracts, server state machine, terminal-status rules, and event messages stay unchanged.
- The raw Event feed remains a diagnostic record and still contains phase and SDK messages.
- Deletion badges, stack IDs, Deployment IDs, and timestamps are unchanged.
- No i18n or new UI library.

## Verification

- `pnpm --filter @opencode-bazook/web test`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm format:check`
- Manual spot-check: open the existing `succeeded` / `finalizing` Deployment; list row and details header/summary show `Ready`, with no `Finalizing` or `(finalizing)` in primary UI.
