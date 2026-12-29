# CLI consent and AWS authentication terminal UX

Make the Local connector CLI consent, AWS authentication, and connect handoff output shorter and clearer. Replace the long warning with one orange sentence, use "Do you accept?", mark the AWS profile prompt optional, show spinner/warning/success steps around AWS authentication, and render the final connect handoff as a styled clack box followed by listening and waiting status lines.

## Terms

- **Local connector**: the operator-machine process that gives the hosted frontend access to infrastructure operations. See [GLOSSARY.md](../../GLOSSARY.md).
- **Connector session**: the active relationship after a Client presents accepted connector credentials. See [GLOSSARY.md](../../GLOSSARY.md).

No new glossary terms are needed.

## Decisions

### Consent and profile copy

- Replace the entire consent warning with one sentence:
  `This allows <webOrigin> to access your AWS CLI and any authenticated contexts.`
- Render the warning sentence orange on an interactive TTY. Non-interactive output prints the same sentence without ANSI color.
- Drop the `WARNING:` prefix and the `Pass --yes to skip this confirmation` hint from the warning. `--yes` remains documented in `--help` and the runbook.
- Use `Do you accept?` as the clack confirmation message and `Do you accept? [y/N] ` as the non-interactive readline prompt.
- Change `clackProfileMessage` to `AWS profile (optional)`; keep the placeholder `default credential chain`.

### AWS authentication steps

- Interactive TTY only:
  1. Show a spinner with `Checking AWS authentication...` while the STS caller-identity check runs. Tie spinner completion to the auth promise/Effect result so success, failure, and interruption all stop it.
  2. If already authenticated, stop the spinner and show `Authenticated as: <arn>`.
  3. If not authenticated, stop the spinner, show an orange warning step: `Not logged in to AWS. Starting CLI login...`.
  4. Run the existing `aws login` or `aws sso login --profile <name>` login flow with child output visible on stderr, keeping the spinner stopped while the child owns the terminal.
  5. Re-check authentication (spinner or status while waiting), then show `Authenticated as: <arn>`.
  6. On auth failure, stop/error the spinner and keep the existing failure message path.
- Display the identity ARN in the clack info line, for example `Authenticated as: arn:aws:iam::123456789012:user/operator`.
- Non-interactive runs keep current behavior: no spinner or styled steps, existing AWS guidance/errors, no token, server, or handoff on auth failure.
- Explicit profile validation and non-interactive failure checks must happen before showing the "Starting CLI login" warning, so a missing profile still fails fast without a misleading login notice.

### Final connect handoff

- Interactive TTY:
  - Render the final handoff only on stderr via clack, after the listener has bound successfully.
  - Render a clack note box with plain/reset title `Click to connect`.
  - Box content:
    - `Open: <handoffUrl>` with the URL bold, underlined, and cyan.
    - An empty line between the Open row and the token row.
    - `Or paste token manually: <token>` with the row dim.
  - Keep the existing URL form: `<webOrigin>/connect#token=<token>&port=<port>` with token and port in the fragment, no query string.
  - After the box, render the listening line with green `➜ Listening on:` and cyan `http://127.0.0.1:<port>/`, then the clack info waiting line (`│` guide and blue `●` plus two spaces before the plain message):
    ```
    ➜ Listening on: http://127.0.0.1:<port>/
    │
    ●  Waiting for connection... (Press Ctrl+C to stop)
    ```
  - Do not write the raw two-line stdout handoff in interactive mode.
- Non-interactive runs:
  - Keep stdout exactly the existing two lines:
    ```
    Connect URL: <handoffUrl>
    Manual token: <token>
    ```
  - Keep stdout free of ANSI styling and keep the token absent from stderr.
- The interactive box may show the token on stderr only when stderr is an interactive TTY. The token still never appears in structured logs, error messages, or argv.

### Color and styling

- Use a small ANSI 256-color orange helper (`38;5;208`) in the terminal boundary; no new dependency.
- Apply custom styles only on interactive TTYs and when `NO_COLOR` is unset; otherwise emit plain text.
- Use bold + underline + cyan (`1;4;36`) for the connect URL and dim (`2`) for the manual-token row.
- Use green (`32`) for the `➜ Listening on:` prefix and cyan (`36`) for the listener URL.
- Keep all clack and terminal formatting inside `apps/server/src/auth/consent.ts`.

## Implementation

### 1. Terminal boundary: `apps/server/src/auth/consent.ts`

- Shorten `consentWarning` to the single sentence with `webOrigin` interpolated.
- Update `consentPrompt` and `clackConfirmMessage`.
- Update `clackProfileMessage`.
- Add style helpers for orange, dim, bold underline cyan, green, and cyan with TTY/`NO_COLOR` handling.
- Update `showClackConsentIntro` to render the orange warning text and keep the clack intro.
- Add clack terminal helpers for the new interactive outputs:
  - spinner controller for `Checking AWS authentication...`, with start/stop/error lifecycle;
  - orange warning step `Not logged in to AWS. Starting CLI login...`;
  - info line `Authenticated as: <arn>`;
  - clack note connect box for handoff URL and manual token;
  - styled `Listening on:` line and clack info `Waiting for connection...` line.
- Keep Promise/Node-stream adapters in this module; never import it from Effect server services or layers.

### 2. AWS authentication phases: `apps/server/src/aws/auth.ts`

- Split the current `resolveAwsIdentity` flow into testable phases or add lifecycle hooks so the CLI can interleave terminal UI without parsing login internals:
  - check caller identity (returns identity or unauthenticated);
  - resolve and validate login plan/profile (missing-profile and non-interactive failures before login);
  - run login with forwarded child output;
  - re-check identity after login.
- Preserve `resolveAwsIdentity` behavior and error messages for existing callers/tests, or compose it from the new phases.
- Ensure an explicit missing profile still fails without attempting login or showing the "Starting CLI login" warning.

### 3. CLI orchestration: `apps/server/src/cli.ts`

- Wire interactive auth lifecycle to the spinner/warning/success helpers:
  - start spinner around the caller-identity check;
  - stop it before login and on every failure/interruption;
  - show orange login warning only after profile validation and interactive login eligibility;
  - run login and re-check with child output on stderr;
  - show `Authenticated as: <arn>` on success.
- Keep non-interactive auth behavior unchanged.
- Keep `showClackStarting` as the pre-bind "starting" step; add `Listening on` / `Waiting for connection...` only after `startServer` reports readiness.
- In interactive mode, render the connect box and status lines to stderr and omit the raw stdout handoff.
- In non-interactive mode, write only `formatHandoffOutput` to stdout and do not emit the interactive box/status lines.
- Preserve the rule that no status message claims the listener is bound before startup completes.

### 4. Docs and ADR

- Amend [ADR 0003](../../docs/adr/0003-local-connector-auth.md) to record:
  - the shortened consent warning and confirmation copy;
  - interactive auth status steps;
  - interactive styled handoff on stderr and unchanged non-interactive stdout handoff;
  - token visibility in the interactive TTY box while still excluded from logs, errors, and argv.
- Update [docs/architecture.md](../../docs/architecture.md), [docs/runbook.md](../../docs/runbook.md), and any affected README startup output description.
- Do not add glossary entries for presentational CLI copy.

### 5. Tests

- `apps/server/test/consent-clack.test.ts`:
  - warning sentence and orange/dim/bold-underline-cyan/green/cyan helpers;
  - `Do you accept?` confirm message;
  - `AWS profile (optional)` profile message;
  - `NO_COLOR` / non-TTY plain fallback.
- `apps/server/test/cli.test.ts`:
  - interactive stderr contains the connect note title, fragment URL, manual token, `Listening on:`, and `Waiting for connection...`;
  - interactive stdout is empty for final handoff;
  - non-interactive stdout remains exactly two lines, token absent from stderr, no styled box/status lines;
  - handoff still appears only after startup readiness and never on startup failure.
- `apps/server/test/cli-auth.test.ts` / auth tests:
  - spinner starts around checking and stops on success/failure/interruption;
  - unauthenticated interactive flow shows orange login warning before login, keeps login child output on stderr, and shows `Authenticated as: <arn>` after re-check;
  - missing profile and non-interactive auth failure paths do not show the login warning;
  - auth failure produces no token, listener, or handoff.
- Update packed-bin smoke expectations in `apps/server/scripts/smoke-packed-bin.ts` so non-interactive artifact stdout remains exact two-line handoff and stderr remains token-free.
- Run server typecheck, lint, tests, and the packed-bin artifact smoke test.
