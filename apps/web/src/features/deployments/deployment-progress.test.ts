import type {
  DeploymentEvent,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import {
  createDeploymentPolling,
  deploymentOutputEntries,
  DeploymentPollIntervalMs,
  initialDeploymentProgressState,
  isTerminalDeploymentStatus,
  mergeDeploymentEvents,
  mergeDeploymentSnapshot,
  safeDeploymentUrl,
  type DeploymentPollingTimers,
  type DeploymentProgressState,
  type FetchDeploymentSnapshot,
} from "./deployment-progress.ts";

const event = (
  seq: number,
  message: string,
  level: DeploymentEvent["level"] = "info",
): DeploymentEvent => ({
  seq,
  timestamp: "2026-01-01T00:00:" + String(seq).padStart(2, "0") + ".000Z",
  level,
  message,
});

const testDeploymentId = "123e4567-e89b-12d3-a456-426614174000";
const testStackId = "OpenCodeBazook-" + testDeploymentId;

const snapshot = (
  overrides: Partial<DeploymentSnapshot> = {},
): DeploymentSnapshot => ({
  id: testDeploymentId,
  stackId: testStackId,
  status: "running",
  phase: "synthesizing",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  lastSeq: 0,
  truncated: false,
  events: [],
  passwordReveal: { available: false, reason: "not_succeeded" },
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
  ...overrides,
});

const outputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-123456789012",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

interface ScheduledTimer {
  readonly callback: () => void;
  readonly intervalMs: number;
  cancelled: boolean;
}

const createManualTimers = () => {
  const entries: ScheduledTimer[] = [];
  let cancelCalls = 0;
  const timers: DeploymentPollingTimers = {
    setTimeout: (callback, intervalMs) => {
      const entry: ScheduledTimer = { callback, intervalMs, cancelled: false };
      entries.push(entry);
      return () => {
        cancelCalls += 1;
        entry.cancelled = true;
      };
    },
  };
  return {
    timers,
    entries,
    cancelCalls: () => cancelCalls,
    active: () => entries.filter((entry) => !entry.cancelled),
    runNext: () => {
      const index = entries.findIndex((entry) => !entry.cancelled);
      if (index === -1) {
        return false;
      }
      for (const entry of entries.splice(index, 1)) {
        entry.callback();
      }
      return true;
    },
  };
};

const deferred = <A>() => {
  let resolve: (value: A) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<A>((settleResolve, settleReject) => {
    resolve = settleResolve;
    reject = settleReject;
  });
  return { promise, resolve, reject };
};

const renderView = (progress: DeploymentProgressState): string =>
  renderToStaticMarkup(
    createElement(DeploymentProgressView, {
      id: "dep-1",
      progress,
      onRetry: () => {},
      onBackToList: () => {},
      onNewDeployment: () => {},
      onRevealPassword: async () => ({ password: "revealed-secret" }),
      onDelete: () => {},
    }),
  );

describe("deployment event and snapshot merging", () => {
  it("deduplicates events by sequence and returns them in sequence order", () => {
    const original = event(2, "second");
    const merged = mergeDeploymentEvents(
      [original, event(1, "first")],
      [event(2, "duplicate second"), event(3, "third"), event(1, "duplicate")],
    );

    expect(merged.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(merged.map((entry) => entry.message)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(merged[1]).toBe(original);
  });

  it("keeps the highest cursor across previous, incoming, and event sequences", () => {
    const previous = snapshot({
      lastSeq: 5,
      events: [event(5, "fifth")],
    });
    const incoming = snapshot({
      lastSeq: 2,
      events: [event(3, "third-before-cursor"), event(4, "fourth")],
    });
    expect(mergeDeploymentSnapshot(previous, incoming).lastSeq).toBe(5);

    const ahead = snapshot({
      lastSeq: 6,
      events: [event(9, "future-event")],
    });
    expect(mergeDeploymentSnapshot(previous, ahead).lastSeq).toBe(9);
  });

  it("merges incremental snapshots without losing events or terminal data", () => {
    const first = snapshot({
      lastSeq: 1,
      events: [event(1, "queued")],
    });
    const second = snapshot({
      lastSeq: 3,
      phase: "deploying",
      events: [event(3, "third"), event(2, "second"), event(3, "duplicate")],
      truncated: true,
    });
    const merged = mergeDeploymentSnapshot(first, second);
    expect(merged.lastSeq).toBe(3);
    expect(merged.truncated).toBe(true);
    expect(merged.phase).toBe("deploying");
    expect(merged.events.map((entry) => entry.seq)).toEqual([1, 2, 3]);

    const final = mergeDeploymentSnapshot(
      merged,
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 4,
        events: [event(4, "Deployment succeeded")],
        outputs,
      }),
    );
    expect(final.status).toBe("succeeded");
    expect(final.outputs).toEqual(outputs);
    expect(final.events.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
    expect(isTerminalDeploymentStatus(final.status)).toBe(true);
  });

  it("updates password reveal state from incoming snapshots without carrying secrets", () => {
    const available = mergeDeploymentSnapshot(
      snapshot({
        passwordReveal: { available: false, reason: "not_succeeded" },
      }),
      snapshot({
        status: "succeeded",
        passwordReveal: { available: true },
      }),
    );
    expect(available.passwordReveal).toEqual({ available: true });
    expect(available).not.toHaveProperty("password");
    expect(JSON.stringify(available)).not.toContain('"password":');

    const revealed = mergeDeploymentSnapshot(
      available,
      snapshot({
        status: "succeeded",
        passwordReveal: { available: false, reason: "already_revealed" },
      }),
    );
    expect(revealed.passwordReveal).toEqual({
      available: false,
      reason: "already_revealed",
    });
  });
});

describe("deployment polling", () => {
  it("polls incrementally with afterSeq and stops on terminal state", async () => {
    const timers = createManualTimers();
    const requests: Array<{ id: string; afterSeq: number }> = [];
    const responses = [
      snapshot({ lastSeq: 1, events: [event(1, "queued")] }),
      snapshot({
        lastSeq: 3,
        phase: "deploying",
        events: [event(3, "third"), event(2, "second")],
      }),
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 4,
        events: [event(4, "Deployment succeeded")],
        outputs,
        finishedAt: "2026-01-01T00:01:00.000Z",
      }),
    ];
    const fetchSnapshot: FetchDeploymentSnapshot = async (request) => {
      requests.push(request);
      const next = responses.shift();
      if (next === undefined) {
        throw new Error("unexpected poll");
      }
      return next;
    };
    const updates: DeploymentProgressState[] = [];
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot,
      onUpdate: (update) => updates.push(update),
      intervalMs: 250,
      timers: timers.timers,
    });

    polling.start();
    await flush();
    expect(requests).toEqual([{ id: "dep-1", afterSeq: 0 }]);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.polling).toBe(true);
    expect(timers.active()).toHaveLength(1);
    expect(timers.active()[0]?.intervalMs).toBe(250);

    timers.runNext();
    await flush();
    expect(requests[1]).toEqual({ id: "dep-1", afterSeq: 1 });
    expect(updates[1]?.snapshot?.events.map((entry) => entry.seq)).toEqual([
      1, 2, 3,
    ]);
    expect(updates[1]?.polling).toBe(true);

    timers.runNext();
    await flush();
    expect(requests[2]).toEqual({ id: "dep-1", afterSeq: 3 });
    expect(updates[2]?.snapshot?.status).toBe("succeeded");
    expect(updates[2]?.snapshot?.outputs).toEqual(outputs);
    expect(updates[2]?.snapshot?.events.map((entry) => entry.seq)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(updates[2]?.polling).toBe(false);
    expect(timers.active()).toHaveLength(0);

    await flush();
    expect(requests).toHaveLength(3);
  });

  it("keeps polling while deletion is in progress and stops after deletion settles", async () => {
    const timers = createManualTimers();
    const responses = [
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "deleting",
          startedAt: "2026-01-01T00:00:03.000Z",
          finishedAt: null,
        },
      }),
      snapshot({
        status: "succeeded",
        phase: "finalizing",
        deletion: {
          state: "deleted",
          startedAt: "2026-01-01T00:00:03.000Z",
          finishedAt: "2026-01-01T00:00:04.000Z",
        },
      }),
    ];
    const updates: DeploymentProgressState[] = [];
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot: async () => {
        const next = responses.shift();
        if (next === undefined) {
          throw new Error("unexpected poll");
        }
        return next;
      },
      onUpdate: (update) => updates.push(update),
      timers: timers.timers,
    });
    polling.start();
    await flush();
    expect(updates[0]?.polling).toBe(true);
    expect(updates[0]?.snapshot?.deletion.state).toBe("deleting");
    expect(timers.active()).toHaveLength(1);

    timers.runNext();
    await flush();
    expect(updates[1]?.snapshot?.deletion.state).toBe("deleted");
    expect(updates[1]?.polling).toBe(false);
    expect(timers.active()).toHaveLength(0);
  });

  it("uses the default interval when none is provided", async () => {
    const timers = createManualTimers();
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot: async () => snapshot({ lastSeq: 1 }),
      onUpdate: () => {},
      timers: timers.timers,
    });
    polling.start();
    await flush();
    expect(timers.active()[0]?.intervalMs).toBe(DeploymentPollIntervalMs);
  });

  it("stops on unmount/disconnect, cancels scheduling, and ignores late responses", async () => {
    const timers = createManualTimers();
    const pending = deferred<DeploymentSnapshot>();
    const updates: DeploymentProgressState[] = [];
    let calls = 0;
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot: () => {
        calls += 1;
        return pending.promise;
      },
      onUpdate: (update) => updates.push(update),
      timers: timers.timers,
    });

    polling.start();
    expect(calls).toBe(1);
    polling.stop();
    pending.resolve(snapshot({ lastSeq: 1, events: [event(1, "late")] }));
    await flush();
    expect(updates).toEqual([]);
    expect(timers.active()).toHaveLength(0);

    // A stopped controller cannot restart or schedule more requests.
    polling.start();
    expect(calls).toBe(1);
  });

  it("cancels a scheduled poll on stop and does not fetch again", async () => {
    const timers = createManualTimers();
    let calls = 0;
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot: async () => {
        calls += 1;
        return snapshot({ lastSeq: 1 });
      },
      onUpdate: () => {},
      timers: timers.timers,
    });
    polling.start();
    await flush();
    expect(calls).toBe(1);
    expect(timers.active()).toHaveLength(1);

    polling.stop();
    expect(timers.cancelCalls()).toBe(1);
    expect(timers.runNext()).toBe(false);
    await flush();
    expect(calls).toBe(1);
  });

  it("publishes a request error, keeps the last snapshot, and stops scheduling", async () => {
    const timers = createManualTimers();
    let fail = false;
    const updates: DeploymentProgressState[] = [];
    const polling = createDeploymentPolling({
      id: "dep-1",
      fetchSnapshot: async () => {
        if (fail) {
          throw new Error("transport failed");
        }
        return snapshot({ lastSeq: 1, events: [event(1, "queued")] });
      },
      describeError: () => "connector unavailable",
      onUpdate: (update) => updates.push(update),
      timers: timers.timers,
    });
    polling.start();
    await flush();
    fail = true;
    timers.runNext();
    await flush();

    expect(updates.at(-1)).toEqual({
      snapshot: snapshot({ lastSeq: 1, events: [event(1, "queued")] }),
      loading: false,
      polling: false,
      requestError: "connector unavailable",
    });
    expect(timers.active()).toHaveLength(0);
  });
});

describe("deployment progress rendering", () => {
  it("shows terminal failure details, phase, and status", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "failed",
        phase: "deploying",
        lastSeq: 2,
        events: [event(1, "queued"), event(2, "Bootstrap failed", "error")],
        error: {
          message: "Bootstrap failed: credentials rejected",
          kind: "bootstrap",
        },
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).toContain("Failed");
    expect(html).toContain("Current phase");
    expect(html).toContain("Deploying");
    expect(html).toContain("Deployment failed");
    expect(html).toContain("Bootstrap failed: credentials rejected");
    expect(html).toContain("Failure stage: bootstrap");
  });

  it("renders successful deployment outputs with a clickable OpenCode URL", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 1,
        events: [event(1, "Deployment succeeded")],
        outputs,
        finishedAt: "2026-01-01T00:01:00.000Z",
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).toContain("Deployment outputs");
    expect(html).toContain('href="https://opencode.example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain(">https://opencode.example.com</a>");
    for (const value of Object.values(outputs)) {
      expect(html).toContain(value);
    }
    expect(html).toContain("Public IP");
    expect(html).toContain("Bucket name");
    expect(html).toContain(testStackId);
  });

  it("renders events in sequence order without duplicates", () => {
    const html = renderView({
      snapshot: snapshot({
        status: "running",
        phase: "synthesizing",
        lastSeq: 2,
        events: [
          event(2, "event-second"),
          event(1, "event-first"),
          event(2, "event-second"),
        ],
      }),
      loading: false,
      polling: true,
      requestError: undefined,
    });

    const firstIndex = html.indexOf("event-first");
    const secondIndex = html.indexOf("event-second");
    expect(firstIndex).toBeGreaterThan(-1);
    expect(secondIndex).toBeGreaterThan(firstIndex);
    expect(html.split("event-second")).toHaveLength(2);
    expect(html).toContain("#1");
    expect(html).toContain("#2");
  });

  it("does not link unsafe OpenCode URLs", () => {
    const unsafeOutputs = { ...outputs, OpenCodeUrl: "javascript:alert(1)" };
    const html = renderView({
      snapshot: snapshot({
        status: "succeeded",
        phase: "finalizing",
        lastSeq: 1,
        outputs: unsafeOutputs,
      }),
      loading: false,
      polling: false,
      requestError: undefined,
    });

    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).toContain("javascript:alert(1)");
    expect(safeDeploymentUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeDeploymentUrl("https://opencode.example.com")).toBe(
      "https://opencode.example.com",
    );
    expect(deploymentOutputEntries(outputs)[0]).toEqual({
      key: "OpenCodeUrl",
      label: "OpenCode URL",
      value: "https://opencode.example.com",
      href: "https://opencode.example.com",
    });
  });

  it("shows the initial loading state", () => {
    const html = renderView(initialDeploymentProgressState);
    expect(html).toContain("Loading deployment snapshot");
  });
});
