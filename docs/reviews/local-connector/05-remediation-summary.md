# Local connector remediation summary

Final verification of the remediation workflow for the Local connector reviews `01-thermo-quality-review.md`, `02-code-review.md`, `03-opencode-comparison.md`, and `04-t3code-comparison.md`. Baseline review commits were added in `c690659`. All remediation commits through `b75eeaa` are included; the only remaining untracked path is the pre-existing `.scratch/` directory, which was never modified or staged.

## Status overview

42 findings tracked: 37 implemented, 4 already satisfied in the worktree, 1 originally deferred and now applied (R03-15); 0 remain deferred.

| ID         | Status            | Summary                                                                                                                                                                                                                |
| ---------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01-1      | implemented       | Load config once at the CLI edge, pass the resolved config into the server layer, remove the dead launch path, and bind before printing the handoff (`11f6018`, `eaebd04`).                                            |
| R01-2      | implemented       | Collapse connector lifecycle ownership to the web state atom and shrink `ConnectorConnection` to a credential store; unify retry/check through revalidate (`9999ba8`).                                                 |
| R01-3      | implemented       | Move connector state and presentation into `lib/connector-state.ts` and an exhaustive presentation table; remove the feature-to-lib inversion (`9999ba8`).                                                             |
| R01-4      | implemented       | Share credential schema and fragment codec in `packages/contracts`; validate stored and handed-off credentials through the shared schema (`9999ba8`).                                                                  |
| R01-5      | implemented       | Remove unused strict Bearer parser helpers and the raw token getter; keep one timing-safe verification boundary (`11f6018`).                                                                                           |
| R01-6      | implemented       | Remove the duplicate HTTP timeout and the internal token service layer; use one Effect timeout boundary and closure auth (`9999ba8`).                                                                                  |
| R02-STD-1  | implemented       | Update repository layout docs for the shared packages (`cb012b9`).                                                                                                                                                     |
| R02-STD-2  | implemented       | Name new Effect services and workflows with `Effect.fn` (`15c343a`).                                                                                                                                                   |
| R02-STD-3  | already-satisfied | Dead `RuntimeLive`/`main` launch path removed; `DefaultConnectorPort` lives in contracts and is consumed by server config.                                                                                             |
| R02-STD-4  | implemented       | Centralize loopback origin, host, port, and web-origin constants in contracts and derive server/client/web consumers from them (`9f59f3f`).                                                                            |
| R02-STD-5  | implemented       | Run CLI orchestration as one Effect program with `ChildProcessSpawner` for browser launch; document and isolate the terminal boundary (`40b1344`).                                                                     |
| R02-STD-6  | implemented       | Use the GLOSSARY term "hosted frontend" consistently in copy, comments, and tests (`15464a5`).                                                                                                                         |
| R02-SPEC-1 | implemented       | Document `CONNECTOR_WEB_ORIGIN`, default hosted/dev origins, and `PORT`; add CLI usage assertions (`ad46a57`).                                                                                                         |
| R02-SPEC-2 | implemented       | Add an injectable connector atom factory and Atom/runtime tests for connect, retry, revalidate, 401 handling, and disconnect (`2a8fbc1`).                                                                              |
| R02-SPEC-3 | implemented       | Require the contracted token-first fragment format; reject reversed order, missing, duplicate, or extra parameters (`3ff6abb`).                                                                                        |
| R02-SPEC-4 | implemented       | Make dev origins explicit via `CONNECTOR_DEV_ORIGINS`, share origin parsing in contracts, and align server allowlist and web CSP (`5209d09`).                                                                          |
| R02-SPEC-5 | already-satisfied | CLI awaits server readiness before printing the handoff or opening the browser, with tests for both paths.                                                                                                             |
| R03-1      | implemented       | Disable the default stdout error reporter, report unreported fatal causes to stderr, bind before handoff, and test occupied-port startup failure (`eaebd04`).                                                          |
| R03-2      | implemented       | Treat fragment credentials as an in-memory candidate and persist only after successful describe; preserve a verified session when a candidate is rejected (`9615990`).                                                 |
| R03-3      | implemented       | Preserve typed client errors through the single timeout boundary and test a fetch that ignores abort signals (`37897b5`).                                                                                              |
| R03-4      | implemented       | Return typed 400/500 JSON connector errors, ref-correlated 500 diagnostics, and schema-error transformations (`73a2867`).                                                                                              |
| R03-5      | implemented       | Log error responses with method, redacted URL, and status; redact credential headers and query parameters (`2244a9e`).                                                                                                 |
| R03-6      | implemented       | Enforce workspace package boundaries with import tests and document dependency direction (`7c2fa8b`).                                                                                                                  |
| R03-7      | implemented       | Make `@opencode-bazook/server` bin-only by removing the untyped package export, with smoke assertions (`886c13e`).                                                                                                     |
| R03-8      | implemented       | Add `--help` and `--version` flags sourced from the package manifest, with tests and smoke coverage (`246d8f3`).                                                                                                       |
| R03-9      | implemented       | Verify production web security headers over HTTP during build and provide a standalone verification script (`f92c0f0`).                                                                                                |
| R03-10     | implemented       | Export named connector contract schemas with stable identifiers and remove duplicate type aliases (`5cba9d4`).                                                                                                         |
| R03-11     | already-satisfied | Single config boundary already lives in `config.ts` with resolved config passed to the server; `process.env` is read only at the CLI edge.                                                                             |
| R03-12     | implemented       | Decode and encode stored connector sessions with an Effect JSON schema codec (`cc1cb70`).                                                                                                                              |
| R03-13     | implemented       | Derive connector version and runtime build externals from `package.json`; separate offline artifact smoke from install smoke (`ccd16be`).                                                                              |
| R03-14     | implemented       | Document private shared connector packages, dependency direction, and workspace commands across README, architecture, and runbook (`ac669b1`).                                                                         |
| R03-15     | applied           | Applied for mutating Deployment endpoints: reject malformed raw request targets before routing and cross-site/same-site browser navigations (`Sec-Fetch-Site`/`Sec-Fetch-Mode`), with raw-socket coverage (`53ee5e1`). |
| R04-1      | already-satisfied | Bind-before-handoff, concise stderr failures with no token, and occupied-port coverage were already complete in `eaebd04`.                                                                                             |
| R04-2      | implemented       | Add closed auth error reasons and HTTP JSON encoders for unauthorized/forbidden errors; clients preserve declared contract errors (`0072de7`).                                                                         |
| R04-3      | implemented       | Gate dev origins by explicit config and derive allowed Hosts from the actual bind host, rejecting unbound IPv6 loopback Hosts (`60ae29e`).                                                                             |
| R04-4      | implemented       | Emit a deployable `dist/_headers` artifact from the canonical security header source and verify it for staleness (`e589196`).                                                                                          |
| R04-5      | implemented       | Redact credentials from structured logs, annotations, causes, headers, and query values; use the redacting stderr logger in production (`3e17845`).                                                                    |
| R04-6      | implemented       | Keep the single CLI server launch path and remove the implicit token-generating `ConnectorToken.layer` (`725cdd2`).                                                                                                    |
| R04-7      | implemented       | Extend packed-bin smoke coverage for protected auth, Origin rejection, and busy-port failures (`45e0a77`).                                                                                                             |
| R04-8      | implemented       | Safely handle throwing browser storage globals and degrade connector session storage to memory-only (`3aa773b`).                                                                                                       |
| R04-9      | implemented       | Cache generated connector HTTP clients per validated credentials and invalidate on disconnect, credential rejection, or credential change (`8aa8ab5`).                                                                 |
| R04-10     | implemented       | Persist fragment credentials only after validation and clear a stale stored session when an invalid handoff fragment arrives (`9615990`, `e90e256`).                                                                   |

## Verification

Run from the repository root on the final worktree:

| Command                                              | Outcome | Notes                                                                                                                                                                                                                 |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                     | passed  | All workspace projects passed.                                                                                                                                                                                        |
| `pnpm lint`                                          | passed  | Initial run failed with a `consistent-type-assertions` error at `apps/server/test/auth.test.ts:159`; fixed by assigning parsed JSON to an `unknown` annotation (`b75eeaa`), then reran clean.                         |
| `pnpm format:check`                                  | passed  | All repository files now pass formatting; the earlier remediation-run flags on `docs/reviews/local-connector/03-opencode-comparison.md` and `04-t3code-comparison.md` were resolved by formatting the review reports. |
| `pnpm test`                                          | passed  | 35 test files, 436 tests passed.                                                                                                                                                                                      |
| `pnpm --filter @opencode-bazook/server run test:bin` | passed  | Packed bin smoke check passed, including install smoke, handoff, auth/Origin checks, help/version, and occupied-port failure.                                                                                         |

Additional verification:

- `git diff --check c690659..HEAD` passed; no conflict markers were found in the remediation diff.
- Reviewed the remediation diff for accidental conflicts, debug leftovers, and ADR 0003 regressions. The only new `console.log` calls are intentional status output in `apps/server/scripts/smoke-packed-bin.ts` and `apps/web/scripts/verify-production-headers.ts`; no debugger statements or focused tests remain.
- ADR 0003 checks confirmed loopback-only binding, fragment-only token handoff, sessionStorage-only persistence with safe fallback, strict typed auth errors, explicit Origin/Host rejection with Host derived from the bind host, raw-target/request-site hardening, redacted request/error logging with logging outermost, and production CSP/security headers emitted consistently.
- `.scratch/` remains untracked and untouched.

## Unresolved and follow-up

- R03-15 is applied: malformed raw request targets and cross-site/same-site browser navigations are rejected globally before routing, covered by `apps/server/test/security.test.ts` and `apps/server/test/raw-security.test.ts`.
- The production hosted frontend origin and production host/CDN remain external decisions under ADR 0003. The chosen host must serve the headers from `createSecurityHeaders("production")` (or consume the generated `dist/_headers` artifact) and set `CONNECTOR_WEB_ORIGIN`.
