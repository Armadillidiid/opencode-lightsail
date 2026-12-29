import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  ConnectorConflict,
  ConnectorPasswordRevealUnavailable,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
  classifyConnectorFailure,
  decodeConnectorError,
  isConnectorClientError,
} from "../src/connector/failure.ts";

it.effect("recognizes typed client errors and rejects unknown errors", () =>
  Effect.sync(() => {
    const conflict = new ConnectorConflict({
      message: "Deployment is busy",
      kind: "active_operation",
    });
    assert.isTrue(isConnectorClientError(conflict));
    assert.isTrue(
      isConnectorClientError(
        new ConnectorUnauthorized({
          message: "Denied",
          reason: "invalid_credential",
        }),
      ),
    );
    assert.isTrue(
      isConnectorClientError(new ConnectorTimeout({ message: "Timed out" })),
    );
    assert.isFalse(isConnectorClientError(new Error("secret value")));
    assert.isFalse(isConnectorClientError({ category: "conflict" }));
  }),
);

it.effect("classifies unrecognized errors as unknown with a safe message", () =>
  Effect.sync(() => {
    const failure = classifyConnectorFailure(
      new Error("leaks bearer token secret"),
    );
    assert.deepStrictEqual(failure, {
      category: "unknown",
      message: "Connector request failed",
    });
    assert.notInclude(failure.message, "secret");
  }),
);

it.effect("preserves typed conflict kind through classification", () =>
  Effect.sync(() => {
    const failure = classifyConnectorFailure(
      new ConnectorConflict({
        message: "Deployment is busy",
        kind: "active_operation",
      }),
    );
    assert.strictEqual(failure.category, "conflict");
    if (failure.category !== "conflict") {
      throw new Error("Expected conflict failure");
    }
    assert.strictEqual(failure.message, "Deployment is busy");
    assert.strictEqual(failure.kind, "active_operation");
  }),
);

it.effect("keeps an untyped status conflict distinct from a typed kind", () =>
  Effect.sync(() => {
    const failure = classifyConnectorFailure(
      new ConnectorConflict({ message: "Connector reported a conflict" }),
    );
    assert.strictEqual(failure.category, "conflict");
    if (failure.category !== "conflict") {
      throw new Error("Expected conflict failure");
    }
    assert.isUndefined(failure.kind);
    assert.strictEqual(failure.message, "Connector reported a conflict");
  }),
);

it.effect("classifies unavailable password reveals with their reason", () =>
  Effect.sync(() => {
    const decoded = decodeConnectorError(
      new ConnectorConflict({ message: "Connector reported a conflict" }),
    );
    assert.strictEqual(classifyConnectorFailure(decoded).category, "conflict");

    const failure = classifyConnectorFailure(
      new ConnectorPasswordRevealUnavailable({
        message: "Password was already revealed",
        reason: "already_revealed",
      }),
    );
    assert.strictEqual(failure.category, "password_reveal_unavailable");
    if (failure.category !== "password_reveal_unavailable") {
      throw new Error("Expected password_reveal_unavailable failure");
    }
    assert.strictEqual(failure.reason, "already_revealed");
  }),
);

it.effect("classifies transport, timeout, and protocol failures", () =>
  Effect.sync(() => {
    const unreachable = classifyConnectorFailure(
      new ConnectorUnreachable({ message: "Connector is unreachable" }),
    );
    assert.deepStrictEqual(unreachable, {
      category: "unreachable",
      message: "Connector is unreachable",
    });

    const timeout = classifyConnectorFailure(
      new ConnectorTimeout({ message: "Connector request timed out" }),
    );
    assert.deepStrictEqual(timeout, {
      category: "timeout",
      message: "Connector request timed out",
    });

    const protocol = classifyConnectorFailure(
      new ConnectorProtocolError({
        message: "Connector returned unexpected status 500",
        status: 500,
        cause: "DecodeError",
      }),
    );
    assert.deepStrictEqual(protocol, {
      category: "protocol",
      message: "Connector returned unexpected status 500",
      status: 500,
    });
  }),
);

it.effect("decodes unknown errors into protocol failures", () =>
  Effect.sync(() => {
    const decoded = decodeConnectorError(new Error("boom"));
    assert.instanceOf(decoded, ConnectorProtocolError);
    assert.strictEqual(decoded.message, "Connector request failed");
    assert.strictEqual(decoded.cause, "Error");
    const failure = classifyConnectorFailure(decoded);
    assert.strictEqual(failure.category, "protocol");
  }),
);
