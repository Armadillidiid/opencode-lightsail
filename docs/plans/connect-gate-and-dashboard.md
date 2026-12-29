# Connect gate and authenticated app

Make the root route a Connect gate until a Connector session exists, then show the authenticated application shell. Combine a Drizzle-style full-page connection experience with npmx-style manual token entry, package-manager command switching, copy, and port override.

## Terms

- **Connector session**: a Client's relationship with a Local connector after its credentials are accepted. See [GLOSSARY.md](../../GLOSSARY.md).
- **Connect gate**: the default Client screen shown when no Connector session exists.

## Decisions

- `/` renders the Connect gate when disconnected and the authenticated app when connected.
- `/connect#token=<token>&port=<port>` remains the CLI fragment handoff entry. The browser consumes and validates the fragment, strips it, then replaces the route with `/`.
- Future authenticated app routes gate back to `/` without a Connector session.
- The Connect gate is a full-page, responsive split layout inspired by Drizzle Studio, not a copy: status header, setup panel with package-manager selector, copyable command, manual token input, port override, and connection status; secondary help panel explains browser requirements and connector startup.
- Package-manager commands for `@opencode-bazook/server`:
  - npm: `npx @opencode-bazook/server`
  - pnpm: `pnpm dlx @opencode-bazook/server`
  - yarn: `yarn dlx @opencode-bazook/server`
  - bun: `bunx @opencode-bazook/server`
  - nub: `nubx @opencode-bazook/server`
  - vp: `vp dlx @opencode-bazook/server`
- Port defaults to `48456` and validates `1..65535`. A non-default port appends `--port <port>` to the generated command.
- The Local connector CLI accepts `--port <n>` and `--port=<n>`. Precedence: CLI flag, then `PORT` environment variable, then `48456`.
- Manual token entry validates with the protected `describe` endpoint and saves only after success, using the same memory plus per-tab `sessionStorage` storage as fragment handoff. No localStorage or cookies.
- When credentials exist but the connector is unreachable, retry automatically about every two seconds with an attempt count and a Retry now action. Stop retrying on connected, invalid-token, or forbidden.
- When no token is known, probe the unauthenticated `/health` endpoint to distinguish connector detected from not running. A token is still required to establish a Connector session.
- Losing the connector while in the app returns to the Connect gate with connection-lost status and reconnect actions.

## Implementation slices

1. **Client runtime and web atoms**: unauthenticated health probe, manual credential authentication action, retry/health polling state with attempt count and injected timing for tests.
2. **Local connector CLI**: `--port` parsing, validation, precedence, usage text, tests.
3. **Web Connect gate**: status header, command selector and copy, manual token and port form, retry/disconnect actions, help panel, browser requirement note.
4. **Routes and app shell**: `/` gate switch, `/connect` handoff adapter, future route guard, minimal authenticated shell with connector details and disconnect.
5. **Docs and verification**: update architecture and ADR 0003 notes, run typecheck, lint, tests, and web build/header verification.
