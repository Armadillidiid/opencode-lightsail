import { assert, describe, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { AwsCliError, runAwsCliWithSpawner } from "../src/aws/cli.ts";

const createOutput = () => {
  let text = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += String(chunk);
      callback();
    },
  });
  return { stream, text: () => text };
};

describe("runAwsCliWithSpawner", () => {
  it.live("captures stdout, stderr, exit code, and forwards output", () => {
    const dir = mkdtempSync(join(tmpdir(), "aws-cli-"));
    const bin = join(dir, "aws");
    writeFileSync(bin, '#!/bin/sh\necho "out:$*"; echo "err:$*" >&2; exit 7\n');
    chmodSync(bin, 0o755);
    const env = {
      ...process.env,
      PATH: dir + ":" + (process.env.PATH ?? ""),
    };
    return Effect.gen(function* () {
      const output = createOutput();
      const result = yield* runAwsCliWithSpawner(
        ["login", "--profile", "dev"],
        {
          env,
          forwardTo: output.stream,
        },
      ).pipe(Effect.provide(NodeServices.layer));

      assert.strictEqual(result.exitCode, 7);
      assert.strictEqual(result.stdout, "out:login --profile dev\n");
      assert.strictEqual(result.stderr, "err:login --profile dev\n");
      assert.include(output.text(), "out:login --profile dev");
      assert.include(output.text(), "err:login --profile dev");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
    );
  });

  it.live("reports a missing AWS CLI as unavailable", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "aws-cli-empty-"));
      try {
        const error = yield* runAwsCliWithSpawner(
          ["sts", "get-caller-identity"],
          {
            env: { PATH: dir },
          },
        ).pipe(Effect.provide(NodeServices.layer), Effect.flip);
        assert.instanceOf(error, AwsCliError);
        if (error instanceof AwsCliError) {
          assert.strictEqual(error.kind, "unavailable");
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
  );
});
