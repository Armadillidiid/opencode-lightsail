import { describe, expect, it } from "vitest";
import {
  ConnectorConflict,
  ConnectorForbidden,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorProtocolError,
  ConnectorUnauthorized,
  ConnectorUnreachable,
} from "@opencode-bazook/client-runtime/connector/failure";
import {
  describeConnectorFailure,
  describeConnectorHealthFailure,
} from "@opencode-bazook/client-runtime/connector/session-state";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import { describeDeletionError } from "./deletion.ts";
import { describePasswordRevealFailure } from "./hooks/use-password-reveal.ts";

const descriptor: ConnectorDescriptor = { name: "bazook", version: "1.2.3" };

describe("connector failure category states", () => {
  it("maps conflict, not_found, and password reveal failures to protocol states", () => {
    const errors = [
      new ConnectorConflict({
        message: "A deployment is already queued or running",
        kind: "active_operation",
      }),
      new ConnectorNotFound({
        message: "Connector resource was not found",
        kind: "deployment",
      }),
      new ConnectorPasswordRevealUnavailable({
        message: "Password was already revealed",
        reason: "already_revealed",
      }),
    ];
    for (const error of errors) {
      expect(describeConnectorFailure(error, 48456)).toEqual({
        state: { status: "protocol-error", port: 48456 },
        clearCredentials: false,
      });
      expect(
        describeConnectorFailure(error, 48456, { descriptor, port: 48456 }),
      ).toEqual({
        state: { status: "connection-lost", port: 48456, descriptor },
        clearCredentials: false,
      });
      expect(describeConnectorHealthFailure(error, 48456)).toEqual({
        status: "protocol-error",
        port: 48456,
      });
    }
  });

  it("keeps explicit auth outcomes distinct from protocol failures", () => {
    expect(
      describeConnectorFailure(
        new ConnectorUnauthorized({
          message: "Connector rejected the bearer token",
          reason: "invalid_credential",
        }),
        48456,
      ),
    ).toEqual({
      state: { status: "invalid-token", port: 48456 },
      clearCredentials: true,
    });
    expect(
      describeConnectorFailure(
        new ConnectorForbidden({
          message: "Connector rejected the request",
          reason: "origin_not_allowed",
        }),
        48456,
      ),
    ).toEqual({
      state: { status: "forbidden", port: 48456 },
      clearCredentials: false,
    });
    expect(
      describeConnectorFailure(
        new ConnectorProtocolError({ message: "Connector request failed" }),
        48456,
      ),
    ).toEqual({
      state: { status: "protocol-error", port: 48456 },
      clearCredentials: false,
    });
  });
});

describe("deletion failure copy", () => {
  it("falls back to the conflict kind copy when the message is blank", () => {
    expect(
      describeDeletionError(
        new ConnectorConflict({ message: "   ", kind: "already_deleted" }),
      ),
    ).toBe("This deployment was already deleted.");
    expect(
      describeDeletionError(
        new ConnectorConflict({
          message: "",
          kind: "deletion_in_progress",
        }),
      ),
    ).toBe("Deletion is already in progress.");
    expect(describeDeletionError(new ConnectorConflict({ message: " " }))).toBe(
      "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
    );
  });

  it("prefers a trimmed conflict message and preserves not_found copy", () => {
    expect(
      describeDeletionError(
        new ConnectorConflict({
          message: "  Deployment is locked by another process.  ",
          kind: "active_operation",
        }),
      ),
    ).toBe("Deployment is locked by another process.");
    expect(
      describeDeletionError(
        new ConnectorNotFound({ message: "Missing deployment" }),
      ),
    ).toBe("The deployment could not be found. It may have been removed.");
  });
});

describe("password reveal failure copy", () => {
  it("preserves the unavailable reason and safe message", () => {
    expect(
      describePasswordRevealFailure(
        new ConnectorPasswordRevealUnavailable({
          message: "Password was already revealed",
          reason: "already_revealed",
        }),
      ),
    ).toEqual({
      message: "Password was already revealed",
      reason: "already_revealed",
    });
  });

  it("omits the reason for other failures and falls back on empty messages", () => {
    expect(
      describePasswordRevealFailure(
        new ConnectorPasswordRevealUnavailable({
          message: "",
          reason: "permission_denied",
        }),
      ),
    ).toEqual({
      message: "Could not reveal password.",
      reason: "permission_denied",
    });
    expect(
      describePasswordRevealFailure(
        new ConnectorUnauthorized({
          message: "Connector rejected the bearer token",
          reason: "invalid_credential",
        }),
      ),
    ).toEqual({
      message: "Connector rejected the bearer token",
      reason: undefined,
    });
    expect(
      describePasswordRevealFailure(new ConnectorUnreachable({ message: "" })),
    ).toEqual({
      message: "Could not reveal password.",
      reason: undefined,
    });
    expect(
      describePasswordRevealFailure(new Error("raw secret detail")),
    ).toEqual({
      message: "Connector request failed",
      reason: undefined,
    });
  });
});
