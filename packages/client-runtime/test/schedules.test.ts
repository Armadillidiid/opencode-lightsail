import { describe, expect, it } from "vitest";
import {
  deriveConnectorHealthSchedule,
  deriveConnectorMonitorSchedule,
  deriveConnectorRetrySchedule,
  nextConnectorRetryProgress,
} from "../src/connector/schedules.ts";
import type { ConnectorState } from "../src/connector/session-state.ts";

const descriptor = { name: "bazook", version: "1.2.3" };
const unreachable: ConnectorState = {
  status: "unreachable",
  port: 48456,
  reason: "unreachable",
};

describe("connector retry schedule", () => {
  it("starts progress for a retryable port and preserves the retry argument", () => {
    expect(deriveConnectorRetrySchedule(unreachable, null)).toEqual({
      kind: "retry",
      port: 48456,
      revalidateArg: null,
      initializeProgress: true,
    });
    expect(
      deriveConnectorRetrySchedule(
        {
          status: "connection-lost",
          port: 48456,
          descriptor,
        },
        { attempts: 2, port: 48456 },
      ),
    ).toEqual({
      kind: "retry",
      port: 48456,
      revalidateArg: { descriptor, port: 48456 },
      initializeProgress: false,
    });
  });

  it("resets recorded progress after leaving the retry cycle", () => {
    expect(
      deriveConnectorRetrySchedule(
        { status: "disconnected" },
        {
          attempts: 1,
          port: 48456,
        },
      ),
    ).toEqual({ kind: "reset-progress" });
    expect(
      deriveConnectorRetrySchedule({ status: "disconnected" }, null),
    ).toEqual({
      kind: "idle",
    });
    expect(
      deriveConnectorRetrySchedule(
        { status: "connected", port: 48456, descriptor },
        { attempts: 1, port: 48456 },
      ),
    ).toEqual({ kind: "reset-progress" });
  });
});

describe("connector retry progress", () => {
  it("increments attempts for the same port and starts at one otherwise", () => {
    expect(nextConnectorRetryProgress(null, 48456)).toEqual({
      attempts: 1,
      port: 48456,
    });
    expect(
      nextConnectorRetryProgress({ attempts: 2, port: 48456 }, 48456),
    ).toEqual({ attempts: 3, port: 48456 });
    expect(
      nextConnectorRetryProgress({ attempts: 2, port: 48456 }, 48457),
    ).toEqual({ attempts: 1, port: 48457 });
  });
});

describe("connector health and monitor schedules", () => {
  it("selects a health probe only for probe states with a valid port", () => {
    expect(
      deriveConnectorHealthSchedule({ status: "disconnected" }, 48456),
    ).toEqual({
      kind: "probe",
      port: 48456,
    });
    expect(
      deriveConnectorHealthSchedule({ status: "disconnected" }, 0),
    ).toEqual({
      kind: "none",
    });
    expect(
      deriveConnectorHealthSchedule(
        { status: "connected", port: 48456, descriptor },
        48456,
      ),
    ).toEqual({ kind: "none" });
  });

  it("selects the background monitor snapshot only for connected sessions", () => {
    expect(
      deriveConnectorMonitorSchedule({
        status: "connected",
        port: 48456,
        descriptor,
      }),
    ).toEqual({ descriptor, port: 48456 });
    expect(deriveConnectorMonitorSchedule(unreachable)).toBeUndefined();
  });
});
