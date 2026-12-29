import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { GetParameterCommand } from "@aws-sdk/client-ssm";
import {
  createSsmSecretsAdapter,
  parseOpenCodePassword,
} from "../src/deployments/ssm.ts";

const input = {
  region: "eu-west-2",
  profile: "dev",
  name: "/opencode-bazook/box/secrets.env",
  withDecryption: true,
};

describe("SSM secrets adapter", () => {
  it.effect("reads a parameter value and forwards WithDecryption", () =>
    Effect.gen(function* () {
      const seen: Array<{
        readonly name: string | undefined;
        readonly withDecryption: boolean | undefined;
      }> = [];
      const adapter = createSsmSecretsAdapter({
        createClient: () => ({
          send: async (command: GetParameterCommand) => {
            seen.push({
              name: command.input.Name,
              withDecryption: command.input.WithDecryption,
            });
            return { Parameter: { Value: "OPENCODE_PASSWORD=secret" } };
          },
        }),
      });
      const result = yield* adapter.getSecretsParameter(input);
      assert.deepStrictEqual(result, {
        status: "found",
        value: "OPENCODE_PASSWORD=secret",
      });
      assert.deepStrictEqual(seen, [
        { name: input.name, withDecryption: true },
      ]);
    }),
  );

  it.effect("classifies ParameterNotFound as not_found", () => {
    const adapter = createSsmSecretsAdapter({
      createClient: () => ({
        send: async () => {
          throw Object.assign(new Error("not found"), {
            name: "ParameterNotFound",
          });
        },
      }),
    });
    return Effect.gen(function* () {
      const result = yield* adapter.getSecretsParameter({
        ...input,
        withDecryption: false,
      });
      assert.deepStrictEqual(result, { status: "not_found" });
    });
  });

  it.effect(
    "classifies access denied and KMS decrypt failures as permission_denied",
    () =>
      Effect.gen(function* () {
        for (const error of [
          Object.assign(new Error("denied"), {
            name: "AccessDeniedException",
          }),
          Object.assign(new Error("decrypt denied"), {
            name: "KMS.NotFoundException",
          }),
          Object.assign(new Error("KMS access denied"), {
            name: "KMSAccessDeniedException",
          }),
          Object.assign(new Error("forbidden"), {
            $metadata: { httpStatusCode: 403 },
          }),
        ]) {
          const adapter = createSsmSecretsAdapter({
            createClient: () => ({
              send: async () => {
                throw error;
              },
            }),
          });
          const result = yield* adapter.getSecretsParameter(input);
          assert.deepStrictEqual(result, { status: "permission_denied" });
        }
      }),
  );

  it.effect("reuses one client per configuration and disposes it", () =>
    Effect.gen(function* () {
      let created = 0;
      let destroyed = 0;
      const adapter = createSsmSecretsAdapter({
        createClient: () => {
          created += 1;
          return {
            send: async () => ({ Parameter: { Value: "OPENCODE_PASSWORD=x" } }),
            destroy: () => {
              destroyed += 1;
            },
          };
        },
      });
      yield* adapter.getSecretsParameter(input);
      yield* adapter.getSecretsParameter({
        ...input,
        withDecryption: false,
      });
      yield* adapter.getSecretsParameter({ ...input, profile: "other" });
      assert.strictEqual(created, 2);
      assert.strictEqual(destroyed, 0);
      yield* adapter.dispose?.() ?? Effect.void;
      assert.strictEqual(destroyed, 2);
    }),
  );

  it.effect(
    "classifies other failures as unavailable without leaking values",
    () => {
      const adapter = createSsmSecretsAdapter({
        createClient: () => ({
          send: async () => {
            throw new Error("service unavailable");
          },
        }),
      });
      return Effect.gen(function* () {
        const result = yield* adapter.getSecretsParameter(input);
        assert.deepStrictEqual(result, { status: "unavailable" });
      });
    },
  );

  it.effect(
    "does not classify transient errors mentioning KMS or access denied by message",
    () =>
      Effect.gen(function* () {
        for (const error of [
          Object.assign(new Error("KMS rate exceeded; retry later"), {
            name: "ThrottlingException",
            $metadata: { httpStatusCode: 400 },
          }),
          Object.assign(new Error("AccessDenied while calling KMS"), {
            name: "InternalServerError",
            $metadata: { httpStatusCode: 500 },
          }),
        ]) {
          const adapter = createSsmSecretsAdapter({
            createClient: () => ({
              send: async () => {
                throw error;
              },
            }),
          });
          const result = yield* adapter.getSecretsParameter(input);
          assert.deepStrictEqual(result, { status: "unavailable" });
        }
      }),
  );
});

describe("parseOpenCodePassword", () => {
  it("parses only the first OPENCODE_PASSWORD line and strips CR", () => {
    assert.strictEqual(
      parseOpenCodePassword(
        "PROVIDER_KEY=abc\r\nOPENCODE_PASSWORD=generated-pass\r\nOTHER=1\nOPENCODE_PASSWORD=second",
      ),
      "generated-pass",
    );
    assert.isUndefined(parseOpenCodePassword("PROVIDER_KEY=only"));
    assert.isUndefined(parseOpenCodePassword("OPENCODE_PASSWORD="));
    assert.isUndefined(parseOpenCodePassword("OPENCODE_PASSWORD=\r\n"));
  });
});
