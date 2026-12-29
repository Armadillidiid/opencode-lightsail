import { assert, describe, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import {
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
} from "@opencode-bazook/contracts";
import { CdkToolkitError } from "../src/deployments/cdk-toolkit.ts";
import type {
  SecretsParameterReadResult,
  SsmSecretsAdapter,
} from "../src/deployments/ssm.ts";
import {
  identity,
  makeRequest,
  outputs,
  waitForSnapshot,
  withService,
} from "./helpers/deployment.ts";

describe("Deployment password reveal", () => {
  it.live(
    "reads a new password after success, reveals it once, and keeps it out of snapshots and events",
    () => {
      const secret = "fresh-generated-password-123";
      const calls: Array<{
        readonly withDecryption: boolean;
        readonly name: string;
      }> = [];
      const ssm: SsmSecretsAdapter = {
        getSecretsParameter: (input) => {
          calls.push({
            withDecryption: input.withDecryption,
            name: input.name,
          });
          const result: SecretsParameterReadResult = input.withDecryption
            ? {
                status: "found",
                value:
                  "PROVIDER_KEY=provider-secret\r\nOPENCODE_PASSWORD=" +
                  secret +
                  "\r\nOTHER=value",
              }
            : { status: "not_found" };
          return Effect.succeed(result);
        },
      };
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("deploying");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.deepStrictEqual(succeeded.passwordReveal, {
              available: true,
            });
            assert.deepStrictEqual(
              calls.map((call) => call.withDecryption),
              [false, true],
            );
            assert.strictEqual(
              calls[0]?.name,
              "/opencode-bazook/" + created.id + "/secrets.env",
            );
            const serialized = JSON.stringify(succeeded);
            assert.notInclude(serialized, secret);
            assert.notInclude(serialized, "provider-secret");
            const summaries = yield* service.list();
            assert.notInclude(JSON.stringify(summaries), secret);
            assert.ok(
              succeeded.events.some((event) =>
                event.message.includes("One-time password reveal"),
              ),
            );

            const revealed = yield* service.revealPassword(created.id);
            assert.deepStrictEqual(revealed, { password: secret });

            const second = yield* Effect.flip(
              service.revealPassword(created.id),
            );
            assert.instanceOf(second, ConnectorPasswordRevealUnavailable);
            assert.strictEqual(second.reason, "already_revealed");
            assert.notInclude(second.message, secret);

            const after = yield* service.get(created.id);
            assert.deepStrictEqual(after.passwordReveal, {
              available: false,
              reason: "already_revealed",
            });
            assert.notInclude(JSON.stringify(after), secret);
            assert.notInclude(JSON.stringify(after.events), secret);
          }),
        {},
        ssm,
      );
    },
  );

  it.live("does not read or reveal an existing Secrets parameter", () => {
    const calls: Array<boolean> = [];
    const ssm: SsmSecretsAdapter = {
      getSecretsParameter: (input) => {
        calls.push(input.withDecryption);
        return Effect.succeed({
          status: "found",
          value: "OPENCODE_PASSWORD=existing-password",
        });
      },
    };
    return withService(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("deploying");
            return outputs;
          }),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          const succeeded = yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "succeeded",
          );
          assert.deepStrictEqual(succeeded.passwordReveal, {
            available: false,
            reason: "existing_parameter",
          });
          assert.deepStrictEqual(calls, [false]);
          assert.notInclude(JSON.stringify(succeeded), "existing-password");
          const error = yield* Effect.flip(service.revealPassword(created.id));
          assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
          assert.strictEqual(error.reason, "existing_parameter");
        }),
      {},
      ssm,
    );
  });

  it.live(
    "still succeeds when the Secrets parameter pre-check is denied",
    () => {
      const ssm: SsmSecretsAdapter = {
        getSecretsParameter: () =>
          Effect.succeed({ status: "permission_denied" }),
      };
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("deploying");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.strictEqual(succeeded.status, "succeeded");
            assert.deepStrictEqual(succeeded.passwordReveal, {
              available: false,
              reason: "permission_denied",
            });
            const warning = succeeded.events.find(
              (event) => event.level === "warn",
            );
            assert.isDefined(warning);
            assert.include(warning.message, "ssm:GetParameter");
            assert.include(warning.message, "aws/ssm");
            const error = yield* Effect.flip(
              service.revealPassword(created.id),
            );
            assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
            assert.strictEqual(error.reason, "permission_denied");
          }),
        {},
        ssm,
      );
    },
  );

  it.live(
    "still succeeds when the post-success decrypted read is denied",
    () => {
      const calls: Array<boolean> = [];
      const ssm: SsmSecretsAdapter = {
        getSecretsParameter: (input) => {
          calls.push(input.withDecryption);
          return Effect.succeed(
            input.withDecryption
              ? { status: "permission_denied" }
              : { status: "not_found" },
          );
        },
      };
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("deploying");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.deepStrictEqual(calls, [false, true]);
            assert.strictEqual(succeeded.status, "succeeded");
            assert.deepStrictEqual(succeeded.passwordReveal, {
              available: false,
              reason: "permission_denied",
            });
            assert.ok(succeeded.events.some((event) => event.level === "warn"));
          }),
        {},
        ssm,
      );
    },
  );

  it.live(
    "still succeeds with unavailable reveal when the Secrets read fails",
    () => {
      const ssm: SsmSecretsAdapter = {
        getSecretsParameter: (input) =>
          Effect.succeed(
            input.withDecryption
              ? {
                  status: "found",
                  value: "PROVIDER_KEY=only-provider-key",
                }
              : { status: "not_found" },
          ),
      };
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("deploying");
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const created = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              created.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.deepStrictEqual(succeeded.passwordReveal, {
              available: false,
              reason: "unavailable",
            });
            assert.notInclude(JSON.stringify(succeeded), "only-provider-key");
            const error = yield* Effect.flip(
              service.revealPassword(created.id),
            );
            assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
            assert.strictEqual(error.reason, "unavailable");
          }),
        {},
        ssm,
      );
    },
  );

  it.live("drops the password candidate when the deployment fails", () => {
    let postSuccessReads = 0;
    const ssm: SsmSecretsAdapter = {
      getSecretsParameter: (input) => {
        if (input.withDecryption) {
          postSuccessReads += 1;
          return Effect.succeed({
            status: "found",
            value: "OPENCODE_PASSWORD=must-not-be-held",
          });
        }
        return Effect.succeed({ status: "not_found" });
      },
    };
    return withService(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("deploying");
            return yield* Effect.fail(
              new CdkToolkitError({
                kind: "deploy",
                message: "Deployment failed: rollback",
              }),
            );
          }),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          const failed = yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "failed",
          );
          assert.strictEqual(postSuccessReads, 0);
          assert.deepStrictEqual(failed.passwordReveal, {
            available: false,
            reason: "not_succeeded",
          });
          assert.notInclude(JSON.stringify(failed), "must-not-be-held");
          const error = yield* Effect.flip(service.revealPassword(created.id));
          assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
          assert.strictEqual(error.reason, "not_succeeded");
        }),
      {},
      ssm,
    );
  });

  it.live("reveals a password atomically to only one concurrent caller", () => {
    const secret = "concurrent-password-secret";
    const ssm: SsmSecretsAdapter = {
      getSecretsParameter: (input) =>
        Effect.succeed(
          input.withDecryption
            ? { status: "found", value: "OPENCODE_PASSWORD=" + secret }
            : { status: "not_found" },
        ),
    };
    return withService(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("deploying");
            return outputs;
          }),
      },
      (service) =>
        Effect.gen(function* () {
          const created = yield* service.create(makeRequest(), identity);
          yield* waitForSnapshot(
            service,
            created.id,
            (snapshot) => snapshot.status === "succeeded",
          );
          const results = yield* Effect.all(
            [
              Effect.result(service.revealPassword(created.id)),
              Effect.result(service.revealPassword(created.id)),
              Effect.result(service.revealPassword(created.id)),
            ],
            { concurrency: "unbounded" },
          );
          const successes = results.filter(Result.isSuccess);
          const failures = results.filter(Result.isFailure);
          assert.strictEqual(successes.length, 1);
          assert.strictEqual(failures.length, 2);
          assert.strictEqual(successes[0]?.success.password, secret);
          for (const failure of failures) {
            assert.instanceOf(
              failure.failure,
              ConnectorPasswordRevealUnavailable,
            );
            assert.strictEqual(failure.failure.reason, "already_revealed");
            assert.notInclude(failure.failure.message, secret);
          }
        }),
      {},
      ssm,
    );
  });

  it.live("returns not found when revealing an unknown deployment", () =>
    withService(
      { deploy: () => Effect.die(new Error("must not run")) },
      (service) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            service.revealPassword("missing-id"),
          );
          assert.instanceOf(error, ConnectorNotFound);
          assert.strictEqual(error.kind, "deployment");
        }),
    ),
  );

  it.live(
    "releases single-flight after failure so a later deployment can run",
    () => {
      let attempts = 0;
      return withService(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              attempts += 1;
              yield* input.onPhase("synthesizing");
              if (attempts === 1) {
                return yield* Effect.fail(
                  new CdkToolkitError({
                    kind: "deploy",
                    message: "Deployment failed: first",
                  }),
                );
              }
              return outputs;
            }),
        },
        (service) =>
          Effect.gen(function* () {
            const first = yield* service.create(makeRequest(), identity);
            const failed = yield* waitForSnapshot(
              service,
              first.id,
              (snapshot) => snapshot.status === "failed",
            );
            assert.strictEqual(failed.status, "failed");
            assert.strictEqual(failed.stackId, "OpenCodeBazook-" + first.id);

            const second = yield* service.create(makeRequest(), identity);
            const succeeded = yield* waitForSnapshot(
              service,
              second.id,
              (snapshot) => snapshot.status === "succeeded",
            );
            assert.deepStrictEqual(succeeded.outputs, outputs);
            assert.strictEqual(
              succeeded.stackId,
              "OpenCodeBazook-" + second.id,
            );
            assert.notStrictEqual(failed.stackId, succeeded.stackId);
          }),
      );
    },
  );
});
