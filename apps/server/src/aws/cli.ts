import { Effect, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import type { Writable } from "node:stream";

export const AwsCliErrorKind = Schema.Literals(["unavailable", "failed"]);
export type AwsCliErrorKind = typeof AwsCliErrorKind.Type;

export class AwsCliError extends Schema.TaggedError<AwsCliError>()(
  "AwsCliError",
  {
    kind: AwsCliErrorKind,
    message: Schema.String,
  },
) {}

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
    const handle = yield* spawner.spawn(command).pipe(
      Effect.mapError(
        (error) =>
          new AwsCliError({
            kind: error.reason._tag === "NotFound" ? "unavailable" : "failed",
            message: error.message,
          }),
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
          Effect.mapError(
            (error) =>
              new AwsCliError({ kind: "failed", message: error.message }),
          ),
        );
        return text;
      });

    const [stdout, stderr, status] = yield* Effect.all(
      [
        consume(handle.stdout),
        consume(handle.stderr),
        handle.exitStatus.pipe(
          Effect.mapError(
            (error) =>
              new AwsCliError({ kind: "failed", message: error.message }),
          ),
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
