import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  BaseCredentials,
  type IoMessage,
  type IoRequest,
} from "@aws-cdk/toolkit-lib";
import type { DeploymentEventLevel } from "@opencode-bazook/contracts";
import {
  createToolkitIoHost,
  createToolkitOptions,
  mapIoLevel,
} from "../src/deployments/toolkit-io.ts";

const createFakeBaseCredentials = (
  calls: Array<{ readonly profile?: string } | undefined>,
) => ({
  awsCliCompatible: (options?: { readonly profile?: string }) => {
    calls.push(options);
    return BaseCredentials.none();
  },
});

describe("CDK toolkit IO", () => {
  it("maps IoHost notifications and auto-responds with default responses", async () => {
    const events: Array<{ level: DeploymentEventLevel; message: string }> = [];
    const ioHost = createToolkitIoHost((level, message) =>
      Effect.sync(() => {
        events.push({ level, message });
      }),
    );
    const errorMessage: IoMessage<unknown> = {
      time: new Date(),
      level: "error",
      action: "synth",
      message: "boom",
      data: {},
    };
    const debugMessage: IoMessage<unknown> = {
      time: new Date(),
      level: "debug",
      action: "synth",
      message: "debug detail",
      data: {},
    };
    await ioHost.notify(errorMessage);
    await ioHost.notify(debugMessage);
    const confirmRequest: IoRequest<unknown, boolean> = {
      time: new Date(),
      level: "info",
      action: "deploy",
      code: "CDK_TOOLKIT_I5060",
      message: "approve?",
      data: {},
      defaultResponse: true,
    };
    const confirmed = await ioHost.requestResponse(confirmRequest);
    assert.strictEqual(confirmed, true);
    assert.deepStrictEqual(events, [
      { level: "error", message: "boom" },
      { level: "info", message: "debug detail" },
      { level: "info", message: "approve?" },
    ]);
    assert.strictEqual(mapIoLevel("warn"), "warn");
    assert.strictEqual(mapIoLevel("result"), "info");
    assert.strictEqual(mapIoLevel("trace"), "info");
  });

  it("builds toolkit options with explicit or default credentials", () => {
    const calls: Array<{ readonly profile?: string } | undefined> = [];
    const baseCredentials = createFakeBaseCredentials(calls);
    const ioHost = createToolkitIoHost(() => Effect.void);
    createToolkitOptions({ profile: "dev", ioHost, baseCredentials });
    createToolkitOptions({ profile: null, ioHost, baseCredentials });
    assert.deepStrictEqual(calls, [{ profile: "dev" }, undefined]);
  });
});
