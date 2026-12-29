import { assert, describe, it } from "@effect/vitest";
import {
  isSensitiveFieldName,
  redactLogText,
  redactLogValue,
} from "../src/redaction.ts";

describe("Redaction primitives", () => {
  it("classifies credential field names consistently in structured values and text", () => {
    const secret = "unique-canonical-secret";
    const sensitiveNames = [
      "authorization",
      "cookie",
      "token",
      "secret",
      "password",
      "credential",
      "apiKey",
      "api_key",
      "x-api-key",
      "authKey",
      "accessKey",
      "accessKeyId",
      "privateKey",
      "signature",
      "key",
      "sig",
      "tailscaleAuthKey",
      "awsSecretAccessKey",
      "OPENCODE_PASSWORD",
    ];
    for (const name of sensitiveNames) {
      assert.isTrue(isSensitiveFieldName(name), `expected ${name} sensitive`);
      assert.deepStrictEqual(redactLogValue({ [name]: secret }), {
        [name]: "REDACTED",
      });
      assert.notInclude(redactLogText(`${name}=${secret}`), secret);
    }

    const safeNames = ["page", "hostname", "region", "monkey"];
    for (const name of safeNames) {
      assert.isFalse(
        isSensitiveFieldName(name),
        `expected ${name} not sensitive`,
      );
      assert.deepStrictEqual(redactLogValue({ [name]: secret }), {
        [name]: secret,
      });
      assert.include(redactLogText(`${name}=${secret}`), secret);
    }
  });
});
