import type {
  DeploymentSnapshot,
  PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import {
  DeploymentPasswordRevealPanel,
  DeploymentPasswordRevealSection,
} from "./components/DeploymentPasswordRevealSection.tsx";
import {
  copyButtonLabel,
  copyMessage,
  createPasswordRevealStore,
  initialPasswordRevealState,
  passwordRevealAvailabilityKey,
  passwordRevealReducer,
  passwordRevealUnavailableCopy,
  PasswordRevealButtonLabel,
  type PasswordRevealState,
} from "./password-reveal.ts";

const noop = () => {};

const renderPanel = (state: PasswordRevealState): string =>
  renderToStaticMarkup(
    createElement(DeploymentPasswordRevealPanel, {
      state,
      onReveal: noop,
      onCopy: noop,
      onHide: noop,
    }),
  );

const outputs = {
  PublicIp: "203.0.113.10",
  BucketName: "opencode-bazook-123456789012",
  Hostname: "opencode.example.com",
  InstanceName: "opencode-bazook",
  OpenCodeUrl: "https://opencode.example.com",
};

const succeededSnapshot = (
  passwordReveal: DeploymentSnapshot["passwordReveal"],
): DeploymentSnapshot => ({
  id: "123e4567-e89b-12d3-a456-426614174000",
  stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
  status: "succeeded",
  phase: "finalizing",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: "2026-01-01T00:01:00.000Z",
  lastSeq: 1,
  truncated: false,
  events: [
    {
      seq: 1,
      timestamp: "2026-01-01T00:00:02.000Z",
      level: "info",
      message: "Deployment succeeded",
    },
  ],
  outputs,
  passwordReveal,
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
});

const unavailableReasons: readonly PasswordRevealUnavailableReason[] = [
  "not_succeeded",
  "existing_parameter",
  "permission_denied",
  "unavailable",
  "already_revealed",
];

describe("password reveal state transitions", () => {
  it("offers reveal when available and maps unavailable snapshots without terminal state", () => {
    expect(initialPasswordRevealState({ available: true })).toEqual({
      kind: "offer",
    });
    expect(passwordRevealAvailabilityKey({ available: true })).toBe(
      "available",
    );
    expect(
      initialPasswordRevealState({
        available: false,
        reason: "already_revealed",
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "already_revealed",
      terminal: false,
    });
    expect(
      passwordRevealAvailabilityKey({
        available: false,
        reason: "already_revealed",
      }),
    ).toBe("unavailable:already_revealed");
  });

  it("walks offer through pending, password, copied, and hidden states", () => {
    const initial = initialPasswordRevealState({ available: true });
    const pending = passwordRevealReducer(initial, { type: "begin" });
    expect(pending).toEqual({ kind: "pending" });

    const password = passwordRevealReducer(pending, {
      type: "revealed",
      password: "generated-secret",
    });
    expect(password).toEqual({
      kind: "password",
      password: "generated-secret",
    });

    const copied = passwordRevealReducer(password, {
      type: "copied",
      outcome: "copied",
    });
    expect(copied).toEqual({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "copied",
    });

    const hidden = passwordRevealReducer(copied, { type: "hide" });
    expect(hidden).toEqual({ kind: "hidden" });
    expect(JSON.stringify(hidden)).not.toContain("generated-secret");
  });

  it("maps every typed failure reason to terminal unavailable and unknown errors to retryable errors", () => {
    for (const reason of unavailableReasons) {
      expect(
        passwordRevealReducer(
          { kind: "pending" },
          {
            type: "failed",
            failure: { message: "ignored", reason },
            canRetry: true,
          },
        ),
      ).toEqual({ kind: "unavailable", reason, terminal: true });
    }

    expect(
      passwordRevealReducer(
        { kind: "pending" },
        {
          type: "failed",
          failure: { message: "transport failed", reason: undefined },
          canRetry: true,
        },
      ),
    ).toEqual({ kind: "error", message: "transport failed", canRetry: true });
    expect(
      passwordRevealReducer(
        { kind: "pending" },
        {
          type: "failed",
          failure: { message: "transport failed", reason: undefined },
          canRetry: false,
        },
      ),
    ).toEqual({ kind: "error", message: "transport failed", canRetry: false });
  });

  it("provides exact guidance for unavailable and already revealed states", () => {
    const existing = passwordRevealUnavailableCopy("existing_parameter");
    expect(existing.message).toBe(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(existing.guidance).toContain("Secrets parameter");
    expect(existing.guidance).toContain("MOTD");

    const already = passwordRevealUnavailableCopy("already_revealed");
    expect(already.message).toBe(
      "Password was already revealed or is no longer available.",
    );
    expect(already.guidance).toContain("SSM Session Manager");
    expect(already.guidance).toContain("MOTD");

    const denied = passwordRevealUnavailableCopy("permission_denied");
    expect(denied.guidance).toContain("ssm:GetParameter");
    expect(denied.guidance).toContain("aws/ssm");
    expect(denied.guidance).toContain("MOTD");
  });

  it("labels copy buttons and messages for each copy outcome", () => {
    expect(copyButtonLabel(undefined)).toBe("Copy");
    expect(copyButtonLabel("copied")).toBe("Copied");
    expect(copyButtonLabel("failed")).toBe("Retry copy");
    expect(copyMessage(undefined)).toBe(
      "Store this password now. It will not be shown again.",
    );
    expect(copyMessage("copied")).toBe("Password copied to clipboard.");
    expect(copyMessage("failed")).toBe(
      "Couldn't copy automatically. Select the password and copy it manually.",
    );
  });
});

describe("password reveal reducer guards", () => {
  it("ignores begin unless the state is offering or a retryable error", () => {
    expect(passwordRevealReducer({ kind: "offer" }, { type: "begin" })).toEqual(
      { kind: "pending" },
    );
    expect(
      passwordRevealReducer(
        { kind: "error", message: "failed", canRetry: true },
        { type: "begin" },
      ),
    ).toEqual({ kind: "pending" });

    const ignored: readonly PasswordRevealState[] = [
      { kind: "pending" },
      { kind: "password", password: "generated-secret" },
      { kind: "hidden" },
      { kind: "unavailable", reason: "already_revealed", terminal: true },
      { kind: "unavailable", reason: "not_succeeded", terminal: false },
      { kind: "error", message: "failed", canRetry: false },
    ];
    for (const state of ignored) {
      expect(passwordRevealReducer(state, { type: "begin" })).toBe(state);
    }
  });

  it("accepts revealed and failed only while pending", () => {
    const nonPending: readonly PasswordRevealState[] = [
      { kind: "offer" },
      { kind: "password", password: "generated-secret" },
      { kind: "hidden" },
      { kind: "unavailable", reason: "already_revealed", terminal: true },
      { kind: "unavailable", reason: "not_succeeded", terminal: false },
      { kind: "error", message: "failed", canRetry: true },
      { kind: "error", message: "failed", canRetry: false },
    ];
    for (const state of nonPending) {
      expect(
        passwordRevealReducer(state, {
          type: "revealed",
          password: "late-secret",
        }),
      ).toBe(state);
      expect(
        passwordRevealReducer(state, {
          type: "failed",
          failure: { message: "ignored", reason: "unavailable" },
          canRetry: true,
        }),
      ).toBe(state);
    }
  });

  it("accepts copied and hide only while a password is revealed", () => {
    const nonPassword: readonly PasswordRevealState[] = [
      { kind: "offer" },
      { kind: "pending" },
      { kind: "hidden" },
      { kind: "unavailable", reason: "already_revealed", terminal: true },
      { kind: "unavailable", reason: "not_succeeded", terminal: false },
      { kind: "error", message: "failed", canRetry: true },
    ];
    for (const state of nonPassword) {
      expect(
        passwordRevealReducer(state, { type: "copied", outcome: "failed" }),
      ).toBe(state);
      expect(passwordRevealReducer(state, { type: "hide" })).toBe(state);
    }

    const password: PasswordRevealState = {
      kind: "password",
      password: "generated-secret",
    };
    const copied = passwordRevealReducer(password, {
      type: "copied",
      outcome: "failed",
    });
    expect(copied).toEqual({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "failed",
    });

    const hidden = passwordRevealReducer(password, { type: "hide" });
    expect(hidden).toEqual({ kind: "hidden" });
    expect(JSON.stringify(hidden)).not.toContain("generated-secret");
    expect(passwordRevealReducer(hidden, { type: "hide" })).toBe(hidden);
  });

  it("keeps terminal unavailable even when sync reveals availability again", () => {
    const terminal: PasswordRevealState = {
      kind: "unavailable",
      reason: "already_revealed",
      terminal: true,
    };
    expect(
      passwordRevealReducer(terminal, {
        type: "sync",
        reveal: { available: true },
      }),
    ).toBe(terminal);
    expect(
      passwordRevealReducer(terminal, {
        type: "sync",
        reveal: { available: false, reason: "permission_denied" },
      }),
    ).toBe(terminal);
  });

  it("follows snapshot availability for non-terminal unavailable and offer states", () => {
    const unavailable = initialPasswordRevealState({
      available: false,
      reason: "not_succeeded",
    });
    expect(
      passwordRevealReducer(unavailable, {
        type: "sync",
        reveal: { available: false, reason: "not_succeeded" },
      }),
    ).toBe(unavailable);
    expect(
      passwordRevealReducer(unavailable, {
        type: "sync",
        reveal: { available: false, reason: "permission_denied" },
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "permission_denied",
      terminal: false,
    });
    expect(
      passwordRevealReducer(unavailable, {
        type: "sync",
        reveal: { available: true },
      }),
    ).toEqual({ kind: "offer" });

    const offer = initialPasswordRevealState({ available: true });
    expect(
      passwordRevealReducer(offer, {
        type: "sync",
        reveal: { available: true },
      }),
    ).toBe(offer);
    expect(
      passwordRevealReducer(offer, {
        type: "sync",
        reveal: { available: false, reason: "not_succeeded" },
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "not_succeeded",
      terminal: false,
    });
  });

  it("keeps error retry capability aligned with reveal availability", () => {
    const retryable: PasswordRevealState = {
      kind: "error",
      message: "transport failed",
      canRetry: true,
    };
    expect(
      passwordRevealReducer(retryable, {
        type: "sync",
        reveal: { available: true },
      }),
    ).toBe(retryable);

    const terminalError = passwordRevealReducer(retryable, {
      type: "sync",
      reveal: { available: false, reason: "not_succeeded" },
    });
    expect(terminalError).toEqual({
      kind: "error",
      message: "transport failed",
      canRetry: false,
    });
    expect(
      passwordRevealReducer(terminalError, {
        type: "sync",
        reveal: { available: false, reason: "permission_denied" },
      }),
    ).toBe(terminalError);
    expect(
      passwordRevealReducer(terminalError, {
        type: "sync",
        reveal: { available: true },
      }),
    ).toEqual({
      kind: "error",
      message: "transport failed",
      canRetry: true,
    });
  });

  it("leaves pending, password, and hidden states untouched by sync", () => {
    const states: readonly PasswordRevealState[] = [
      { kind: "pending" },
      { kind: "password", password: "generated-secret" },
      { kind: "hidden" },
    ];
    for (const state of states) {
      expect(
        passwordRevealReducer(state, {
          type: "sync",
          reveal: { available: true },
        }),
      ).toBe(state);
      expect(
        passwordRevealReducer(state, {
          type: "sync",
          reveal: { available: false, reason: "permission_denied" },
        }),
      ).toBe(state);
    }
  });
});

describe("password reveal store lifecycle", () => {
  it("starts from the initial state for the supplied reveal", () => {
    expect(createPasswordRevealStore({ available: true }).getState()).toEqual({
      kind: "offer",
    });
    expect(
      createPasswordRevealStore({
        available: false,
        reason: "permission_denied",
      }).getState(),
    ).toEqual({
      kind: "unavailable",
      reason: "permission_denied",
      terminal: false,
    });
  });

  it("notifies subscribers only on state changes and keeps references on ignored events", () => {
    const store = createPasswordRevealStore({ available: true });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const pending = store.dispatch({ type: "begin" });
    expect(pending).toEqual({ kind: "pending" });
    expect(listener).toHaveBeenCalledTimes(1);

    expect(store.dispatch({ type: "begin" })).toBe(pending);
    expect(store.getState()).toBe(pending);
    expect(listener).toHaveBeenCalledTimes(1);

    const password = store.dispatch({
      type: "revealed",
      password: "generated-secret",
    });
    expect(password).toEqual({
      kind: "password",
      password: "generated-secret",
    });
    expect(listener).toHaveBeenCalledTimes(2);

    expect(store.dispatch({ type: "revealed", password: "other-secret" })).toBe(
      password,
    );
    expect(listener).toHaveBeenCalledTimes(2);

    const copied = store.dispatch({ type: "copied", outcome: "copied" });
    expect(copied).toEqual({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "copied",
    });
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
    const hidden = store.dispatch({ type: "hide" });
    expect(hidden).toEqual({ kind: "hidden" });
    expect(JSON.stringify(store.getState())).not.toContain("generated-secret");
    expect(listener).toHaveBeenCalledTimes(3);

    expect(store.dispatch({ type: "hide" })).toBe(hidden);
    expect(store.dispatch({ type: "copied", outcome: "failed" })).toBe(hidden);
    expect(store.dispatch({ type: "sync", reveal: { available: true } })).toBe(
      hidden,
    );
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("never exposes the old password after hiding", () => {
    const store = createPasswordRevealStore({ available: true });
    store.dispatch({ type: "begin" });
    store.dispatch({ type: "revealed", password: "generated-secret" });
    const hidden = store.dispatch({ type: "hide" });
    expect(hidden).toEqual({ kind: "hidden" });
    expect(JSON.stringify(store.getState())).not.toContain("generated-secret");
    expect(JSON.stringify(hidden)).not.toContain("generated-secret");
  });
});

describe("password reveal rendering", () => {
  it("renders the explicit reveal action and warning copy", () => {
    const html = renderPanel(initialPasswordRevealState({ available: true }));
    expect(html).toContain(PasswordRevealButtonLabel);
    expect(html).toContain("shown only once");
    expect(html).toContain("Reveal at most once");
  });

  it("disables the action while reveal is pending", () => {
    const html = renderPanel({ kind: "pending" });
    expect(html).toContain("Revealing password");
    expect(html).toContain("disabled");
  });

  it("renders the revealed password with copy and hide actions", () => {
    const html = renderPanel({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "copied",
    });
    expect(html).toContain("generated-secret");
    expect(html).toContain("OpenCode password");
    expect(html).toContain("Copied");
    expect(html).toContain("Hide password");
    expect(html).toContain("Password copied to clipboard.");
  });

  it("renders copy failure guidance and retry wording", () => {
    const html = renderPanel({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "failed",
    });
    expect(html).toContain("Retry copy");
    expect(html).toContain("copy it manually.");
    expect(html).not.toContain("Password copied to clipboard.");
  });

  it("renders hidden and unavailable states without offering reveal again", () => {
    const hidden = renderPanel({ kind: "hidden" });
    expect(hidden).toContain("Password hidden");
    expect(hidden).not.toContain(PasswordRevealButtonLabel);

    for (const terminal of [false, true]) {
      const existing = renderPanel({
        kind: "unavailable",
        reason: "existing_parameter",
        terminal,
      });
      expect(existing).toContain(
        "Existing Secrets parameter retained; password is not revealed here.",
      );
      expect(existing).not.toContain(PasswordRevealButtonLabel);
    }

    const denied = renderPanel({
      kind: "unavailable",
      reason: "permission_denied",
      terminal: true,
    });
    expect(denied).toContain("ssm:GetParameter");
    expect(denied).toContain("aws/ssm");

    const already = renderPanel({
      kind: "unavailable",
      reason: "already_revealed",
      terminal: false,
    });
    expect(already).toContain(
      "Password was already revealed or is no longer available.",
    );
    expect(already).not.toContain(PasswordRevealButtonLabel);
  });

  it("renders an error with retry only when reveal remains available", () => {
    const retryable = renderPanel({
      kind: "error",
      message: "transport failed",
      canRetry: true,
    });
    expect(retryable).toContain("Could not reveal password");
    expect(retryable).toContain("transport failed");
    expect(retryable).toContain(PasswordRevealButtonLabel);

    const terminal = renderPanel({
      kind: "error",
      message: "transport failed",
      canRetry: false,
    });
    expect(terminal).toContain("transport failed");
    expect(terminal).not.toContain(PasswordRevealButtonLabel);
  });

  it("renders the reveal section in the succeeded deployment view without exposing a password", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: {
          snapshot: succeededSnapshot({ available: true }),
          loading: false,
          polling: false,
          requestError: undefined,
        },
        onRetry: noop,
        onBackToList: noop,
        onNewDeployment: noop,
        onRevealPassword: async () => ({ password: "generated-secret" }),
        onDelete: noop,
      }),
    );
    expect(html).toContain(PasswordRevealButtonLabel);
    expect(html).not.toContain("generated-secret");

    const existing = renderToStaticMarkup(
      createElement(DeploymentProgressView, {
        id: "dep-1",
        progress: {
          snapshot: succeededSnapshot({
            available: false,
            reason: "existing_parameter",
          }),
          loading: false,
          polling: false,
          requestError: undefined,
        },
        onRetry: noop,
        onBackToList: noop,
        onNewDeployment: noop,
        onRevealPassword: async () => ({ password: "generated-secret" }),
        onDelete: noop,
      }),
    );
    expect(existing).toContain(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(existing).not.toContain(PasswordRevealButtonLabel);

    const section = renderToStaticMarkup(
      createElement(DeploymentPasswordRevealSection, {
        id: "dep-1",
        reveal: { available: true },
        onRevealPassword: async () => ({ password: "generated-secret" }),
      }),
    );
    expect(section).toContain(PasswordRevealButtonLabel);
  });
});
