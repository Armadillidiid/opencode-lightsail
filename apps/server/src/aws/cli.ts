import { Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import type { Writable } from "node:stream";

export type AwsCliErrorKind = "unavailable" | "failed";

export class AwsCliError extends Error {
  readonly kind: AwsCliErrorKind;

  constructor(kind: AwsCliErrorKind, message: string) {
    super(message);
    this.name = "AwsCliError";
    this.kind = kind;
  }
}

export interface AwsCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface AwsCliRunOptions {
  readonly stdin?: "inherit" | "ignore";
  readonly forwardTo?: Writable;
  readonly env?: NodeJS.ProcessEnv;
}

export type AwsCliRunner = (
  args: ReadonlyArray<string>,
  options?: AwsCliRunOptions,
) => Effect.Effect<AwsCliResult, AwsCliError>;

/** Run an aws CLI command through the Effect child-process spawner. */
export const runAwsCliWithSpawner = (
  args: ReadonlyArray<string>,
  options: AwsCliRunOptions = {},
): Effect.Effect<AwsCliResult, AwsCliError, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    const command = ChildProcess.make("aws", args, {
      stdin: options.stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
      ...(options.env === undefined
        ? {}
        : { env: options.env, extendEnv: false }),
    });
    const handle = yield* spawner
      .spawn(command)
      .pipe(
        Effect.mapError(
          (error) =>
            new AwsCliError(
              error.reason._tag === "NotFound" ? "unavailable" : "failed",
              error.message,
            ),
        ),
      );

    const consume = (
      stream: Stream.Stream<
        Uint8Array,
        import("effect/PlatformError").PlatformError
      >,
    ) =>
      Effect.gen(function* () {
        let text = "";
        yield* stream.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) =>
            Effect.sync(() => {
              text += chunk;
              options.forwardTo?.write(chunk);
            }),
          ),
          Effect.mapError((error) => new AwsCliError("failed", error.message)),
        );
        return text;
      });

    const [stdout, stderr, status] = yield* Effect.all(
      [
        consume(handle.stdout),
        consume(handle.stderr),
        handle.exitStatus.pipe(
          Effect.mapError((error) => new AwsCliError("failed", error.message)),
        ),
      ],
      { concurrency: "unbounded" },
    );
    return {
      exitCode: status._tag === "Exited" ? Number(status.code) : 1,
      stdout,
      stderr,
    };
  }).pipe(Effect.scoped);
