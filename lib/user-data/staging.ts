import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOTSTRAP_ASSET } from "./constants.ts";

const stagedDirectories = new Set<string>();
let cleanupRegistered = false;

const registerCleanup = (): void => {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.once("exit", () => {
    for (const directory of stagedDirectories) {
      rmSync(directory, { recursive: true, force: true });
    }
    stagedDirectories.clear();
  });
};

/**
 * Writes a rendered bootstrap script to a fresh temporary directory and returns
 * the file path for use as a CDK S3 asset source. Staged directories are removed
 * on process exit.
 */
export const stageBootstrapAsset = (script: string): string => {
  registerCleanup();
  const directory = mkdtempSync(join(tmpdir(), "opencode-bazook-bootstrap-"));
  stagedDirectories.add(directory);
  const filePath = join(directory, BOOTSTRAP_ASSET);
  writeFileSync(filePath, script, { encoding: "utf8", mode: 0o700 });
  return filePath;
};
