import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { DeploymentOutputs } from "@opencode-bazook/contracts";
import { CdkToolkitError } from "../src/deployments/cdk-toolkit-error.ts";
import {
  deleteStackIfPresent,
  fetchStackOutputs,
  waitForStackDeletion,
  type CloudFormationClientLike,
} from "../src/deployments/cloudformation.ts";
import { TEST_BUCKET_NAME, TEST_STACK_ID } from "./helpers/deployment.ts";

const outputs: DeploymentOutputs = {
  PublicIp: "203.0.113.10",
  BucketName: TEST_BUCKET_NAME,
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const outputList: ReadonlyArray<{
  readonly OutputKey: string;
  readonly OutputValue: string;
}> = [
  { OutputKey: "PublicIp", OutputValue: outputs.PublicIp },
  { OutputKey: "BucketName", OutputValue: outputs.BucketName },
  { OutputKey: "Hostname", OutputValue: outputs.Hostname },
  { OutputKey: "InstanceName", OutputValue: outputs.InstanceName },
  { OutputKey: "OpenCodeUrl", OutputValue: outputs.OpenCodeUrl },
];

const fakeCloudFormation = (
  onDescribe?: (stackId: string) => void,
  outputOverride: ReadonlyArray<{
    readonly OutputKey: string;
    readonly OutputValue: string;
  }> = outputList,
): CloudFormationClientLike => ({
  describeStacks: async (stackId) => {
    onDescribe?.(stackId);
    return { Stacks: [{ Outputs: outputOverride }] };
  },
  deleteStack: async () => {},
});

describe("CloudFormation adapter", () => {
  it.effect(
    "fetches the five required outputs and rejects incomplete responses",
    () =>
      Effect.gen(function* () {
        const client = fakeCloudFormation();
        assert.deepStrictEqual(
          yield* fetchStackOutputs(client, TEST_STACK_ID),
          outputs,
        );
        const incomplete = fakeCloudFormation(
          undefined,
          outputList.slice(0, 2),
        );
        const error = yield* Effect.flip(
          fetchStackOutputs(incomplete, TEST_STACK_ID),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "outputs");
        assert.include(error.message, "outputs are unavailable");
        assert.include(
          error.message,
          "missing stack outputs: Hostname, InstanceName, OpenCodeUrl",
        );
      }),
  );

  it.effect("accepts an empty PublicIp output from a NAT deployment", () => {
    const natOutputs: DeploymentOutputs = {
      PublicIp: "",
      BucketName: outputs.BucketName,
      Hostname: "box.tail1234.ts.net",
      InstanceName: outputs.InstanceName,
      OpenCodeUrl: "https://box.tail1234.ts.net",
    };
    const client = fakeCloudFormation(undefined, [
      { OutputKey: "PublicIp", OutputValue: "" },
      { OutputKey: "BucketName", OutputValue: natOutputs.BucketName },
      { OutputKey: "Hostname", OutputValue: natOutputs.Hostname },
      { OutputKey: "InstanceName", OutputValue: natOutputs.InstanceName },
      { OutputKey: "OpenCodeUrl", OutputValue: natOutputs.OpenCodeUrl },
    ]);
    return Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* fetchStackOutputs(client, TEST_STACK_ID),
        natOutputs,
      );
    });
  });

  it.effect(
    "rejects a missing CloudFormation stack when fetching outputs",
    () => {
      const client: CloudFormationClientLike = {
        describeStacks: async () => ({ Stacks: [] }),
        deleteStack: async () => {},
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          fetchStackOutputs(client, TEST_STACK_ID),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "outputs");
        assert.include(
          error.message,
          'Stack "' + TEST_STACK_ID + '" was not found',
        );
      });
    },
  );

  it.effect(
    "maps output retrieval failures to typed outputs errors preserving the cause",
    () => {
      const failure = new Error("Access denied");
      failure.name = "AccessDeniedException";
      const client: CloudFormationClientLike = {
        describeStacks: async () => {
          throw failure;
        },
        deleteStack: async () => {},
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          fetchStackOutputs(client, TEST_STACK_ID),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "outputs");
        assert.include(error.message, "outputs are unavailable");
        assert.include(error.message, "Access denied");
        assert.strictEqual(error.cause, failure);
      });
    },
  );

  it.effect("treats a missing stack as successful deletion", () => {
    const calls: Array<string> = [];
    const client: CloudFormationClientLike = {
      describeStacks: async () => ({ Stacks: [] }),
      deleteStack: async (stackId) => {
        calls.push(stackId);
        const error = new Error(
          "Stack with id " + TEST_STACK_ID + " does not exist",
        );
        error.name = "ValidationError";
        throw error;
      },
    };
    return Effect.gen(function* () {
      yield* deleteStackIfPresent(client, TEST_STACK_ID);
      assert.deepStrictEqual(calls, [TEST_STACK_ID]);
    });
  });

  it.effect(
    "reports non-missing delete failures with typed delete kind",
    () => {
      const failure = new Error("Access denied");
      failure.name = "AccessDeniedException";
      const client: CloudFormationClientLike = {
        describeStacks: async () => ({ Stacks: [] }),
        deleteStack: async () => {
          throw failure;
        },
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          deleteStackIfPresent(client, TEST_STACK_ID),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "delete");
        assert.include(error.message, "Stack deletion failed: Access denied");
        assert.strictEqual(error.cause, failure);
      });
    },
  );

  it.effect("treats a missing stack during deletion polling as success", () => {
    let describeCalls = 0;
    const client: CloudFormationClientLike = {
      describeStacks: async () => {
        describeCalls += 1;
        if (describeCalls === 1) {
          return { Stacks: [{ StackStatus: "DELETE_IN_PROGRESS" }] };
        }
        const error = new Error(
          "Stack with id " + TEST_STACK_ID + " does not exist",
        );
        error.name = "ValidationError";
        throw error;
      },
      deleteStack: async () => {},
    };
    return Effect.gen(function* () {
      yield* waitForStackDeletion({
        cloudFormation: client,
        stackId: TEST_STACK_ID,
        intervalMs: 0,
        maxAttempts: 3,
      });
      assert.strictEqual(describeCalls, 2);
    });
  });

  it.effect(
    "reports CloudFormation deletion failures with typed delete kind",
    () => {
      let describeCalls = 0;
      const client: CloudFormationClientLike = {
        describeStacks: async () => {
          describeCalls += 1;
          return {
            Stacks: [{ StackStatus: "DELETE_FAILED" }],
          };
        },
        deleteStack: async () => {},
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          waitForStackDeletion({
            cloudFormation: client,
            stackId: TEST_STACK_ID,
            intervalMs: 0,
            maxAttempts: 3,
          }),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "delete");
        assert.include(error.message, "DELETE_FAILED");
        assert.strictEqual(describeCalls, 1);
      });
    },
  );

  it.effect(
    "does not retry CloudFormation lookup failures while polling deletion",
    () => {
      let describeCalls = 0;
      const failure = new Error("Access denied");
      failure.name = "AccessDeniedException";
      const client: CloudFormationClientLike = {
        describeStacks: async () => {
          describeCalls += 1;
          throw failure;
        },
        deleteStack: async () => {},
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          waitForStackDeletion({
            cloudFormation: client,
            stackId: TEST_STACK_ID,
            intervalMs: 0,
            maxAttempts: 3,
          }),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "delete");
        assert.include(error.message, "Stack deletion failed: Access denied");
        assert.strictEqual(error.cause, failure);
        assert.strictEqual(describeCalls, 1);
      });
    },
  );

  it.effect("times out after the configured deletion poll attempts", () => {
    let describeCalls = 0;
    const client: CloudFormationClientLike = {
      describeStacks: async () => {
        describeCalls += 1;
        return { Stacks: [{ StackStatus: "DELETE_IN_PROGRESS" }] };
      },
      deleteStack: async () => {},
    };
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        waitForStackDeletion({
          cloudFormation: client,
          stackId: TEST_STACK_ID,
          intervalMs: 0,
          maxAttempts: 2,
        }),
      );
      assert.instanceOf(error, CdkToolkitError);
      assert.strictEqual(error.kind, "delete");
      assert.include(
        error.message,
        "Stack deletion failed: Timed out waiting for stack deletion",
      );
      assert.strictEqual(describeCalls, 2);
    });
  });

  it.effect("times out immediately when maxAttempts is zero", () => {
    let describeCalls = 0;
    const client: CloudFormationClientLike = {
      describeStacks: async () => {
        describeCalls += 1;
        return { Stacks: [] };
      },
      deleteStack: async () => {},
    };
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        waitForStackDeletion({
          cloudFormation: client,
          stackId: TEST_STACK_ID,
          intervalMs: 0,
          maxAttempts: 0,
        }),
      );
      assert.instanceOf(error, CdkToolkitError);
      assert.strictEqual(error.kind, "delete");
      assert.include(error.message, "Timed out waiting for stack deletion");
      assert.strictEqual(describeCalls, 0);
    });
  });
});
