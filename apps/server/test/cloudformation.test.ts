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
  it("fetches the five required outputs and rejects incomplete responses", async () => {
    const client = fakeCloudFormation();
    assert.deepStrictEqual(
      await fetchStackOutputs(client, TEST_STACK_ID),
      outputs,
    );
    const incomplete = fakeCloudFormation(undefined, outputList.slice(0, 2));
    let error: unknown;
    try {
      await fetchStackOutputs(incomplete, TEST_STACK_ID);
    } catch (caught) {
      error = caught;
    }
    assert.instanceOf(error, Error);
    if (error instanceof Error) {
      assert.include(
        error.message,
        "missing stack outputs: Hostname, InstanceName, OpenCodeUrl",
      );
    }
  });

  it("accepts an empty PublicIp output from a NAT deployment", async () => {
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
    assert.deepStrictEqual(
      await fetchStackOutputs(client, TEST_STACK_ID),
      natOutputs,
    );
  });

  it("rejects a missing CloudFormation stack when fetching outputs", async () => {
    const client: CloudFormationClientLike = {
      describeStacks: async () => ({ Stacks: [] }),
      deleteStack: async () => {},
    };
    let error: unknown;
    try {
      await fetchStackOutputs(client, TEST_STACK_ID);
    } catch (caught) {
      error = caught;
    }
    assert.instanceOf(error, Error);
    if (error instanceof Error) {
      assert.include(
        error.message,
        'Stack "' + TEST_STACK_ID + '" was not found',
      );
    }
  });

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
      const client: CloudFormationClientLike = {
        describeStacks: async () => ({ Stacks: [] }),
        deleteStack: async () => {
          const error = new Error("Access denied");
          error.name = "AccessDeniedException";
          throw error;
        },
      };
      return Effect.gen(function* () {
        const error = yield* Effect.flip(
          deleteStackIfPresent(client, TEST_STACK_ID),
        );
        assert.instanceOf(error, CdkToolkitError);
        assert.strictEqual(error.kind, "delete");
        assert.include(error.message, "Stack deletion failed: Access denied");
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
      const client: CloudFormationClientLike = {
        describeStacks: async () => ({
          Stacks: [{ StackStatus: "DELETE_FAILED" }],
        }),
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
      });
    },
  );
});
