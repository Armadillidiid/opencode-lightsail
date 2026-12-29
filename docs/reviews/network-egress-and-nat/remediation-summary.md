# Network egress and NAT review remediation summary

Branch: `refactor/vpc-validation`  
Date: 2026-12-29

## Review summaries

- **Thermo:** The branch implements the NAT-egress plan end to end: resolver route classification, per-subnet BPA checks, exposure-aware IGW/NAT preference, conditional Elastic IP and output behavior, contract coverage, and documentation. Findings concerned structure: interleaved eligibility checks and AWS I/O, repetitive route-target classification, unlinked optional EIP fields, duplicated subnet identity validation, oversized test files, and an unrelated glossary term.
- **Standards:** No hard documented-standard violations in product code. Import boundaries, explicit `.ts` extensions, no `any`/assertions/non-null assertions, no new dependencies, no VPC resources, and no secrets in docs/templates/outputs/config all held. Low-severity findings covered the unrelated `Deployment form` glossary entry, architecture attribution for `resolveStackNetwork`, missing ADR `Status` section, repetitive route-target ladder, misleading `validateDefaultRoute` name, and duplicated fake EC2 clients.
- **Spec:** Strong compliance with the network egress/NAT plan: route and active-state validation, effective BPA behavior, IGW-first deterministic selection, Tailscale/Caddy exposure gating, explicit-pin parity, conditional EIP, empty `PublicIp` for NAT, and the single `{ client }` resolver seam. Low-severity findings covered unrelated documentation edits bundled into the NAT change and undocumented gateway-subnet BPA lookup-failure tolerance.

## Findings

| Key    | Source | Title                                                                                                      | Status                 | Commit(s)                                    |
| ------ | ------ | ---------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------- |
| TQ-1   | TQ     | Discovery selection interleaves pure candidate eligibility with per-candidate AWS I/O                      | Implemented and merged | `1def302`, merge `0a56fe0`                   |
| TQ-2   | TQ     | Route-target description is an 85-line copy-pasted if cascade                                              | Implemented and merged | `fd4224c`, merge `8588593`                   |
| TQ-3   | TQ     | Conditional Elastic IP state is modeled as two independent optionals instead of an egress-tagged union     | Implemented and merged | `9611e83`, merge `743ce81`                   |
| TQ-4   | TQ     | Subnet identity validation and type narrowing are duplicated across three layers with unreachable branches | Implemented and merged | `9ab7a3d`, merge `5095e1b`                   |
| TQ-5   | TQ     | Test files crossed the 1000-line boundary and stack wiring tests duplicate full resolver scenarios         | Implemented and merged | `eb7ef87`, merge `eb432b0`                   |
| TQ-6   | TQ     | Unrelated "Deployment form" glossary term included in NAT egress commit                                    | Implemented and merged | `08bead0`, merge `65c0338`                   |
| STD-1  | STD    | Unrelated `Deployment form` glossary entry leaks into NAT feature commit                                   | Implemented and merged | `2396667`, merge `99af92c`                   |
| STD-2  | STD    | Architecture doc misattributes `resolveStackNetwork` to `bin/app.ts`                                       | Implemented and merged | `f6c0312`, merge `1b09dda`                   |
| STD-3  | STD    | ADR 0004 omits the Status section used by all existing ADRs                                                | Implemented and merged | `c4aee91`, merge `3e973fd`                   |
| STD-4  | STD    | Long repeated route-target conditional ladder in `describeRouteTarget`                                     | Implemented and merged | `79ea143`, merge `d6205bc`                   |
| STD-5  | STD    | `validateDefaultRoute` name hides its selection return value                                               | Implemented and merged | `3dde787`, merge `58135f4`                   |
| STD-6  | STD    | Duplicated fake EC2 clients across infra test files                                                        | Implemented and merged | `1c37a5d`, merge `e5e544c`; repair `89fd56c` |
| SPEC-1 | SPEC   | Unrelated documentation changes committed with network egress work                                         | Implemented and merged | `9027a80`, merge `c75fdd7`                   |
| SPEC-2 | SPEC   | Gateway-subnet lookup failures are treated as not cut off beyond the documented NAT-gateway fallback       | Implemented and merged | `f88562f`, merge `f52cdae`; repair `ab7648e` |

## Merge and conflict resolution results

All 14 remediation branches merged into `refactor/vpc-validation` with no remaining unmerged `fix/vpc-network-*` branches. Worktrees under `/tmp/opencode/worktrees/vpc-network` were removed; the directory is empty.

- **TQ-1/TQ-2**: Clean merges; tq-1 introduced two-phase discovery and tq-2 a route-target table.
- **TQ-3/TQ-4**: Clean merge for tq-3; tq-4 conflicted with the newer two-phase resolver and kept the HEAD pipeline while preserving the narrowed `SubnetIdentity` intent.
- **TQ-5/TQ-6/STD-1**: Clean or test-split-compatible merges; tq-5's split test files absorbed HEAD's two new selection tests, and both duplicate glossary removals converged on the same state.
- **STD-2/STD-3**: Clean doc merges correcting architecture attribution and adding ADR `Status`.
- **STD-4**: Kept the table-driven `ROUTE_TARGET_RULES` implementation over HEAD's earlier table and ported four route-target test rows into `resolve-network-routes.test.ts`.
- **STD-5**: Kept the two-phase resolver pipeline while applying the `selectDefaultRoute` rename and comment.
- **STD-6**: Ported the shared EC2 test fake into the split resolver and stack-wiring test helpers; repaired narrowed command and `InstanceType` types in `ec2-fake.ts`.
- **SPEC-1**: Clean; restored README/runbook scope while preserving NAT docs.
- **SPEC-2**: Kept the split test structure, renamed the existing gateway-subnet failure test, ported the missing-row scenario test into `resolve-network-bpa.test.ts`, and added the missing `Scenario` type import.

## Verification

Run from `/home/emmanuel/ghq/github.com/Armadillidiid/opencode-lightsail` on `refactor/vpc-validation` at `ab7648e`:

| Command                                             | Outcome                                |
| --------------------------------------------------- | -------------------------------------- |
| `pnpm typecheck`                                    | Passed across all 5 workspace projects |
| `pnpm lint`                                         | Passed (`oxlint --type-aware`)         |
| `pnpm test`                                         | Passed: 61 test files, 727 tests       |
| `pnpm exec oxfmt --check <24 branch-changed files>` | Passed; all files formatted            |

Final verification found no failures, so no post-merge remediation commits were required. Git status showed only the pre-existing untracked `.scratch/` and `docs/plans/deployment-form.md`, which were left untouched.

## Remaining issues

None blocking. The merged `fix/vpc-network-*` branches remain local and unpushed. Pre-existing untracked files `.scratch/` and `docs/plans/deployment-form.md` remain untouched, and `docs/plans/deployment-form.md` is intentionally excluded from `format:check`.
