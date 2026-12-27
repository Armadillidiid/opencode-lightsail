import { gzipSync } from "node:zlib";
import { USER_DATA_STUB_PATH } from "./constants.ts";

/** Lightsail launch script limit after CloudFormation base64-encodes UserData. */
export const MAX_USER_DATA_ENCODED_BYTES = 16 * 1024;
/**
 * Effective raw UserData limit: CloudFormation base64-encodes the template
 * UserData string before Lightsail enforces 16 KiB, so raw bytes must be at
 * most 3/4 of the encoded limit (12 KiB).
 */
export const MAX_USER_DATA_RAW_BYTES = 12 * 1024;
/** Legacy alias for the effective raw UserData budget. */
export const MAX_USER_DATA_BYTES = MAX_USER_DATA_RAW_BYTES;

/**
 * Lightsail rejects launch scripts over 16 KB after CloudFormation base64
 * encodes UserData, so the rendered bootstrap is compressed with gzip+base64
 * behind a tiny POSIX stub. The stub decodes to USER_DATA_STUB_PATH (distinct
 * from the executing stub and bootstrap paths), chmods 0700, and execs /bin/sh
 * on the decoded bash-handoff wrapper. Throws if the compressed stub exceeds
 * either the effective raw UTF-8 limit or the outer base64-encoded limit.
 */
export const compressUserData = (script: string): string => {
  const encoded = gzipSync(Buffer.from(script, "utf8")).toString("base64");
  const compressed = [
    "#!/bin/sh",
    "set -eu",
    `echo '${encoded}' | base64 -d | gzip -dc > ${USER_DATA_STUB_PATH}`,
    `chmod 0700 ${USER_DATA_STUB_PATH}`,
    `exec /bin/sh ${USER_DATA_STUB_PATH}`,
    "",
  ].join("\n");
  const rawBytes = Buffer.byteLength(compressed, "utf8");
  const encodedBytes = Buffer.byteLength(
    Buffer.from(compressed, "utf8").toString("base64"),
    "utf8",
  );
  if (
    rawBytes > MAX_USER_DATA_RAW_BYTES ||
    encodedBytes > MAX_USER_DATA_ENCODED_BYTES
  ) {
    throw new Error(
      `Compressed user data exceeds Lightsail budget: ${rawBytes} raw bytes (limit ${MAX_USER_DATA_RAW_BYTES}) and ${encodedBytes} base64 bytes (limit ${MAX_USER_DATA_ENCODED_BYTES})`,
    );
  }
  return compressed;
};
