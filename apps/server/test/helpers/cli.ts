import { Effect, Redacted } from "effect";
import { createServer, type Server } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { promptClackConfirm } from "../../src/auth/terminal-prompts.ts";
import type { CliDeps } from "../../src/cli.ts";
import type { StartServerOptions } from "../../src/cli/server-process.ts";

export const createOutput = () => {
  let text = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += String(chunk);
      callback();
    },
  });
  return { stream, text: () => text };
};

export const createTtyOutput = (columns = 240) => {
  const output = createOutput();
  Object.defineProperty(output.stream, "isTTY", { value: true });
  Object.defineProperty(output.stream, "columns", { value: columns });
  return output;
};

export const testToken = "test-token-abc123";

export const defaultIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

export const withOccupiedPort = <A, E>(
  use: (port: number) => Effect.Effect<A, E>,
): Effect.Effect<A, E | Error> =>
  Effect.acquireUseRelease(
    Effect.callback<{ readonly server: Server; readonly port: number }, Error>(
      (resume) => {
        const server = createServer();
        server.once("error", (error) => resume(Effect.fail(error)));
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (address === null || typeof address === "string") {
            server.close();
            resume(Effect.fail(new Error("Expected an inet address")));
            return;
          }
          resume(Effect.succeed({ server, port: address.port }));
        });
      },
    ),
    ({ port }) => use(port),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

export const makeDeps = (
  overrides: Partial<CliDeps> = {},
  options: { readonly ttyStderr?: boolean } = {},
) => {
  const stdout = createOutput();
  const stderr = options.ttyStderr ? createTtyOutput() : createOutput();
  const started: StartServerOptions[] = [];
  const opened: string[] = [];
  let tokenCalls = 0;
  const deps: CliDeps = {
    stdin: new PassThrough(),
    stdout: stdout.stream,
    stderr: stderr.stream,
    env: {
      PORT: "51000",
      CONNECTOR_WEB_ORIGIN: "https://app.example.com",
    },
    confirm: () => Effect.succeed(true),
    openUrl: (url) =>
      Effect.sync(() => {
        opened.push(url);
      }),
    startServer: (options) =>
      Effect.sync(() => {
        started.push(options);
      }),
    generateToken: () => {
      tokenCalls += 1;
      return Redacted.make(testToken);
    },
    promptProfile: () => Effect.succeed(undefined),
    authenticate: () => Effect.succeed(defaultIdentity),
    ...overrides,
  };
  return {
    deps,
    stdout,
    stderr,
    started,
    opened,
    tokenCalls: () => tokenCalls,
  };
};

export const makeInteractiveClackDeps = (outcome: boolean | symbol) =>
  makeDeps(
    {
      interactive: true,
      confirm: (options) =>
        Effect.promise(() => promptClackConfirm(options, async () => outcome)),
    },
    { ttyStderr: true },
  );
