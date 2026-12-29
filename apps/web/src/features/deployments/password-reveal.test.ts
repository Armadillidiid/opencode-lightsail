import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";
import { DeploymentPasswordRevealPanel } from "./components/DeploymentPasswordRevealSection.tsx";
import { DeploymentPasswordRevealSection } from "./components/DeploymentPasswordRevealSection.tsx";
import {
  beginPasswordReveal,
  completePasswordReveal,
  hidePasswordReveal,
  initialLocalPasswordRevealState,
  passwordRevealFailureState,
  passwordRevealReducer,
  passwordRevealUnavailableCopy,
  passwordRevealView,
  PasswordRevealButtonLabel,
  setPasswordRevealCopyOutcome,
} from "./password-reveal.ts";

const noop = () => {};

const renderPanel = (
  view: Parameters<typeof DeploymentPasswordRevealPanel>[0]["view"],
): string =>
  renderToStaticMarkup(
    createElement(DeploymentPasswordRevealPanel, {
      view,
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

describe("password reveal state transitions", () => {
  it("offers reveal only when available, then models pending, revealed, hidden, and copied states", () => {
    expect(
      passwordRevealView({ available: true }, initialLocalPasswordRevealState),
    ).toMatchObject({
      kind: "offer",
    });
    expect(
      passwordRevealView({ available: true }, beginPasswordReveal()),
    ).toEqual({ kind: "pending" });

    const revealed = completePasswordReveal("generated-secret");
    expect(passwordRevealView({ available: true }, revealed)).toEqual({
      kind: "password",
      password: "generated-secret",
    });
    const copied = setPasswordRevealCopyOutcome(revealed, "copied");
    expect(passwordRevealView({ available: true }, copied)).toEqual({
      kind: "password",
      password: "generated-secret",
      copyOutcome: "copied",
    });

    const hidden = hidePasswordReveal(copied);
    expect(passwordRevealView({ available: true }, hidden)).toEqual({
      kind: "hidden",
    });
    expect(JSON.stringify(hidden)).not.toContain("generated-secret");
    expect(
      passwordRevealView(
        { available: false, reason: "already_revealed" },
        hidden,
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("uses one reducer for reveal lifecycle transitions", () => {
    const pending = passwordRevealReducer(initialLocalPasswordRevealState, {
      type: "begin",
    });
    expect(pending).toEqual({ status: "pending" });
    const password = passwordRevealReducer(pending, {
      type: "complete",
      password: "generated-secret",
    });
    expect(password).toEqual({
      status: "password",
      password: "generated-secret",
    });
    const copied = passwordRevealReducer(password, {
      type: "copy",
      outcome: "copied",
    });
    expect(copied).toEqual({
      status: "password",
      password: "generated-secret",
      copyOutcome: "copied",
    });
    expect(passwordRevealReducer(copied, { type: "hide" })).toEqual({
      status: "hidden",
    });
    expect(
      passwordRevealReducer(pending, {
        type: "fail",
        reason: "already_revealed",
        message: "ignored",
      }),
    ).toEqual({ status: "unavailable", reason: "already_revealed" });
    expect(
      passwordRevealReducer(pending, {
        type: "fail",
        reason: undefined,
        message: "transport failed",
      }),
    ).toEqual({ status: "error", message: "transport failed" });
  });

  it("maps unavailable reasons and unknown errors to non-secret states", () => {
    for (const reason of [
      "not_succeeded",
      "existing_parameter",
      "permission_denied",
      "unavailable",
      "already_revealed",
    ] as const) {
      const view = passwordRevealView(
        { available: false, reason },
        initialLocalPasswordRevealState,
      );
      expect(view).toEqual({ kind: "unavailable", reason });
      expect(passwordRevealFailureState(reason, "ignored")).toEqual({
        status: "unavailable",
        reason,
      });
    }
    expect(passwordRevealFailureState(undefined, "transport failed")).toEqual({
      status: "error",
      message: "transport failed",
    });
  });

  it("provides exact guidance for unavailable and already revealed states", () => {
    expect(passwordRevealUnavailableCopy("existing_parameter").message).toBe(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(passwordRevealUnavailableCopy("already_revealed").message).toBe(
      "Password was already revealed or is no longer available.",
    );
    const denied = passwordRevealUnavailableCopy("permission_denied");
    expect(denied.guidance).toContain("ssm:GetParameter");
    expect(denied.guidance).toContain("aws/ssm");
    expect(denied.guidance).toContain("MOTD");
  });
});

describe("password reveal rendering", () => {
  it("renders the explicit reveal action and warning copy", () => {
    const html = renderPanel(
      passwordRevealView({ available: true }, initialLocalPasswordRevealState),
    );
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

  it("renders hidden and unavailable states without offering reveal again", () => {
    const hidden = renderPanel({ kind: "hidden" });
    expect(hidden).toContain("Password hidden");
    expect(hidden).not.toContain(PasswordRevealButtonLabel);

    const existing = renderPanel({
      kind: "unavailable",
      reason: "existing_parameter",
    });
    expect(existing).toContain(
      "Existing Secrets parameter retained; password is not revealed here.",
    );
    expect(existing).not.toContain(PasswordRevealButtonLabel);

    const denied = renderPanel({
      kind: "unavailable",
      reason: "permission_denied",
    });
    expect(denied).toContain("ssm:GetParameter");
    expect(denied).toContain("aws/ssm");

    const already = renderPanel({
      kind: "unavailable",
      reason: "already_revealed",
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
