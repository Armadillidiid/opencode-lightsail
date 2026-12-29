import { assert, describe, it } from "@effect/vitest";
import {
  consumeRevealSlot,
  InitialRevealSlot,
  parseOpenCodePassword,
  passwordRevealOf,
  precheckReveal,
  resolveRevealAfterRead,
} from "../src/deployments/password-reveal.ts";

describe("password reveal policy", () => {
  it("derives contract reveal state from tagged reveal slots", () => {
    assert.deepStrictEqual(passwordRevealOf(InitialRevealSlot), {
      available: false,
      reason: "not_succeeded",
    });
    assert.deepStrictEqual(
      passwordRevealOf({ kind: "available", password: "secret" }),
      { available: true },
    );
    assert.deepStrictEqual(passwordRevealOf({ kind: "revealed" }), {
      available: false,
      reason: "already_revealed",
    });
    assert.deepStrictEqual(
      passwordRevealOf({ kind: "unavailable", reason: "permission_denied" }),
      { available: false, reason: "permission_denied" },
    );
  });

  it("plans precheck outcomes and post-success reads as reveal resolutions", () => {
    assert.deepStrictEqual(precheckReveal({ status: "not_found" }), {
      kind: "fresh",
    });
    assert.deepStrictEqual(precheckReveal({ status: "found", value: "x" }), {
      kind: "resolved",
      resolution: {
        slot: { kind: "unavailable", reason: "existing_parameter" },
        eventLevel: "info",
        eventMessage:
          "Password reveal is unavailable because the Secrets parameter already existed before this deployment. Use the existing Secrets parameter, SSM, or MOTD to retrieve the OpenCode password.",
      },
    });
    assert.deepStrictEqual(
      precheckReveal({ status: "permission_denied" }).kind,
      "resolved",
    );
    assert.deepStrictEqual(
      precheckReveal({ status: "unavailable" }).kind,
      "resolved",
    );

    const readable = resolveRevealAfterRead({
      status: "found",
      value: "PROVIDER=1\r\nOPENCODE_PASSWORD=fresh\r\n",
    });
    assert.deepStrictEqual(readable.slot, {
      kind: "available",
      password: "fresh",
    });
    assert.strictEqual(readable.eventLevel, "info");

    for (const result of [
      { status: "found", value: "PROVIDER=only" },
      { status: "not_found" },
      { status: "unavailable" },
    ] as const) {
      assert.strictEqual(
        resolveRevealAfterRead(result).slot.kind,
        "unavailable",
      );
    }
    const denied = resolveRevealAfterRead({ status: "permission_denied" });
    assert.deepStrictEqual(denied.slot, {
      kind: "unavailable",
      reason: "permission_denied",
    });
    assert.include(denied.eventMessage, "ssm:GetParameter");
    assert.include(denied.eventMessage, "aws/ssm");
  });

  it("parses only the first OPENCODE_PASSWORD line and strips CR", () => {
    assert.strictEqual(
      parseOpenCodePassword(
        "PROVIDER_KEY=abc\r\nOPENCODE_PASSWORD=generated-pass\r\nOTHER=1\nOPENCODE_PASSWORD=second",
      ),
      "generated-pass",
    );
    assert.isUndefined(parseOpenCodePassword("PROVIDER_KEY=only"));
    assert.isUndefined(parseOpenCodePassword("OPENCODE_PASSWORD="));
    assert.isUndefined(parseOpenCodePassword("OPENCODE_PASSWORD=\r\n"));
  });

  it("consumes an available slot once and preserves terminal reasons", () => {
    const first = consumeRevealSlot({ kind: "available", password: "secret" });
    assert.deepStrictEqual(first.outcome, {
      kind: "revealed",
      password: "secret",
    });
    assert.deepStrictEqual(first.nextSlot, { kind: "revealed" });

    const second = consumeRevealSlot(first.nextSlot);
    assert.deepStrictEqual(second.outcome, {
      kind: "unavailable",
      reason: "already_revealed",
    });
    assert.deepStrictEqual(second.nextSlot, first.nextSlot);

    const unavailable = consumeRevealSlot({
      kind: "unavailable",
      reason: "existing_parameter",
    });
    assert.deepStrictEqual(unavailable.outcome, {
      kind: "unavailable",
      reason: "existing_parameter",
    });
  });
});
