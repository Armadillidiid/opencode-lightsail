import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "@opencode-bazook/client-runtime/connector/session-state";
import { ConnectorStatusHeader } from "./ConnectorStatusHeader.tsx";
import type { ConnectorActionKind } from "./presentation.ts";

const descriptor = { name: "bazook", version: "1.2.3" };
const noop = () => {};
const actionHandlers: Record<ConnectorActionKind, () => void> = {
  check: noop,
  retry: noop,
  disconnect: noop,
};

const renderHeader = (options: {
  readonly state: ConnectorState;
  readonly attempts?: number;
  readonly healthState?: ConnectorHealthState;
  readonly healthPort?: number;
  readonly busy?: boolean;
}): string =>
  renderToStaticMarkup(
    createElement(ConnectorStatusHeader, {
      state: options.state,
      attempts: options.attempts ?? 0,
      healthState: options.healthState ?? { status: "idle" },
      healthPort: options.healthPort,
      busy: options.busy ?? false,
      onCheckHealth: noop,
      actionHandlers,
    }),
  );

describe("ConnectorStatusHeader", () => {
  it("renders the retry row only while the lifecycle retry is active", () => {
    const retrying = renderHeader({
      state: { status: "unreachable", port: 48456, reason: "unreachable" },
      attempts: 3,
    });
    expect(retrying).toContain("Still trying, attempt 3");
    expect(retrying).toContain("retrying every 2 seconds");

    const connected = renderHeader({
      state: { status: "connected", port: 48456, descriptor },
      attempts: 3,
    });
    expect(connected).not.toContain("Still trying");
    expect(connected).not.toContain("retrying every");
  });

  it("renders the health row only for states that probe health", () => {
    const probing = renderHeader({
      state: { status: "disconnected" },
      healthPort: 48456,
    });
    expect(probing).toContain("Check now");
    expect(probing).toContain("Waiting to check");

    const connected = renderHeader({
      state: { status: "connected", port: 48456, descriptor },
      healthPort: 48456,
      healthState: { status: "detected", port: 48456 },
    });
    expect(connected).not.toContain("Check now");
    expect(connected).not.toContain("Local connector detected");

    const retryable = renderHeader({
      state: { status: "unreachable", port: 48456, reason: "unreachable" },
      healthPort: 48456,
    });
    expect(retryable).not.toContain("Check now");
  });

  it("hides stale health results from a different port", () => {
    const stale = renderHeader({
      state: { status: "disconnected" },
      healthPort: 48456,
      healthState: { status: "detected", port: 48457 },
    });
    expect(stale).toContain("Checking for Local connector");
    expect(stale).toContain("localhost:48456");
    expect(stale).not.toContain("Local connector detected");
    expect(stale).not.toContain("localhost:48457");

    const fresh = renderHeader({
      state: { status: "disconnected" },
      healthPort: 48456,
      healthState: { status: "detected", port: 48456 },
    });
    expect(fresh).toContain("Local connector detected");
  });

  it("renders lifecycle actions and busy state", () => {
    const connecting = renderHeader({
      state: { status: "connecting", port: 48456 },
      busy: true,
    });
    expect(connecting).toContain(
      "Connecting to Local connector on localhost:48456",
    );
    expect(connecting).not.toContain("Check connection");
    expect(connecting).not.toContain("Disconnect");

    const connected = renderHeader({
      state: { status: "connected", port: 48456, descriptor },
    });
    expect(connected).toContain("Check connection");
    expect(connected).toContain("Disconnect");
    expect(connected).toContain("bazook");
    expect(connected).toContain("1.2.3");
  });
});
