import { assert, describe, it } from "@effect/vitest";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
} from "@opencode-bazook/contracts";
import {
  DeploymentConflict,
  DeploymentInvalidRequest,
  DeploymentNotFound,
  RevealUnavailable,
  type DeploymentConflictKind,
} from "../src/deployments/errors.ts";
import {
  toConnectorConflict,
  toConnectorInvalidRequest,
  toConnectorNotFound,
  toConnectorPasswordRevealUnavailable,
} from "../src/http/errors.ts";

describe("Deployment HTTP error mapping", () => {
  it("maps domain validation errors to typed 400 contract errors", () => {
    const mapped = toConnectorInvalidRequest(
      new DeploymentInvalidRequest({ message: "invalid deployment request" }),
    );
    assert.instanceOf(mapped, ConnectorInvalidRequest);
    assert.strictEqual(mapped._tag, "ConnectorInvalidRequest");
    assert.strictEqual(mapped.message, "invalid deployment request");
    assert.strictEqual(mapped.kind, "validation");
  });

  it("maps domain not-found errors to typed 404 contract errors", () => {
    const mapped = toConnectorNotFound(
      new DeploymentNotFound({
        message: 'Deployment "missing-id" was not found',
        deploymentId: "missing-id",
      }),
    );
    assert.instanceOf(mapped, ConnectorNotFound);
    assert.strictEqual(mapped._tag, "ConnectorNotFound");
    assert.strictEqual(mapped.message, 'Deployment "missing-id" was not found');
    assert.strictEqual(mapped.kind, "deployment");
  });

  it("maps every domain conflict kind to typed 409 contract errors", () => {
    const kinds: ReadonlyArray<DeploymentConflictKind> = [
      "active_operation",
      "deployment_not_deletable",
      "deletion_in_progress",
      "already_deleted",
    ];
    for (const kind of kinds) {
      const mapped = toConnectorConflict(
        new DeploymentConflict({ message: "conflict: " + kind, kind }),
      );
      assert.instanceOf(mapped, ConnectorConflict);
      assert.strictEqual(mapped._tag, "ConnectorConflict");
      assert.strictEqual(mapped.message, "conflict: " + kind);
      assert.strictEqual(mapped.kind, kind);
    }
  });

  it("maps domain reveal errors to typed 409 contract errors", () => {
    const mapped = toConnectorPasswordRevealUnavailable(
      new RevealUnavailable({
        message: "Password reveal is no longer available",
        reason: "already_revealed",
      }),
    );
    assert.instanceOf(mapped, ConnectorPasswordRevealUnavailable);
    assert.strictEqual(mapped._tag, "ConnectorPasswordRevealUnavailable");
    assert.strictEqual(
      mapped.message,
      "Password reveal is no longer available",
    );
    assert.strictEqual(mapped.reason, "already_revealed");
  });
});
