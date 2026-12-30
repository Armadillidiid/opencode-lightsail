import { NodeRuntime } from "@effect/platform-node";
import { Cause, Effect, Exit, Layer, Redacted, Runtime } from "effect";
import type { ConnectorConfigService } from "../config.ts";
import type { AwsIdentityService } from "../aws/identity.ts";
import { RedactedLoggerLive } from "../http/logging.ts";
import { makeServerLiveForToken } from "../server.ts";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface StartServerOptions {
  readonly token: Redacted.Redacted<string>;
  readonly config: ConnectorConfigService;
  readonly identity: AwsIdentityService;
  readonly onStopped?: () => void;
}

const startServerProgram = Effect.fn("defaultStartServer")(function* (
  token: Redacted.Redacted<string>,
  config: ConnectorConfigService,
  identity: AwsIdentityService,
  onStarted: () => void,
) {
  yield* Layer.build(makeServerLiveForToken(token, config, identity));
  yield* Effect.sync(onStarted);
  yield* Effect.never;
});

/**
 * Treat SIGINT/SIGTERM shutdown of the long-running server as a clean stop
 * rather than a failed run (Effect's default teardown reports 130). Non-interrupt
 * failures keep the standard error exit-code mapping. The optional callback
 * runs after the server scope has finalized.
 */
export const makeServerTeardown =
  (onStopped?: () => void): Runtime.Teardown =>
  (exit, onExit) => {
    if (Exit.isSuccess(exit)) {
      onExit(0);
      return;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      onStopped?.();
      onExit(0);
      return;
    }
    Runtime.defaultTeardown(exit, onExit);
  };

/**
 * Node process-lifecycle boundary: run the server as the process main fiber so
 * SIGINT/SIGTERM scope finalizers still release the listener, while exposing
 * startup readiness or failure to the Effect CLI program. This is the only
 * place the CLI hands the server lifetime to NodeRuntime.runMain.
 */
export const defaultStartServer = ({
  token,
  config,
  identity,
  onStopped,
}: StartServerOptions): Effect.Effect<void, Error> =>
  Effect.callback<void, Error>((resume) => {
    let settled = false;
    const settle = (startupError?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      resume(
        startupError === undefined ? Effect.void : Effect.fail(startupError),
      );
    };

    const program = Effect.scoped(
      startServerProgram(token, config, identity, () => settle()),
    ).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          settle(
            error.cause instanceof Error
              ? error.cause
              : new Error(errorMessage(error.cause ?? error)),
          ),
        ),
      ),
      // Fatal causes are reported explicitly to stderr so stdout remains only
      // the two handoff lines; the default runMain reporter writes to stdout.
      Effect.tapCause((cause) =>
        Effect.sync(() => {
          if (Cause.hasInterruptsOnly(cause)) {
            return;
          }
          if (!Runtime.getErrorReported(Cause.squash(cause))) {
            return;
          }
          process.stderr.write(Cause.pretty(cause) + "\n");
        }),
      ),
      // Effect's server runtime logs "Listening on ..." by default. Route all
      // runtime logs through the redacting stderr logger so stdout remains only
      // the two handoff lines and secrets never reach stderr.
      Effect.provide(RedactedLoggerLive),
    );

    NodeRuntime.runMain(program, {
      disableErrorReporting: true,
      teardown: makeServerTeardown(onStopped),
    });
  });
