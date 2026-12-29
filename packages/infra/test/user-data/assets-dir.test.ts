import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readAsset } from "../../lib/user-data/assets.ts";
import {
  renderBootstrap,
  renderTailscaleSetupScript,
} from "../../lib/user-data/render.ts";
import { renderUserDataStub } from "../../lib/user-data/stub.ts";
import {
  STUB_ASSET_FIXTURE,
  TAILSCALE_FIXTURE,
  USER_DATA_FIXTURE,
} from "../helpers.ts";

const packageAssetsDir = fileURLToPath(
  new URL("../../assets", import.meta.url),
);
const marker = "# custom-assets-marker";
const tempDirs: string[] = [];

const customAssetsDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-bazook-assets-"));
  tempDirs.push(dir);
  cpSync(packageAssetsDir, dir, { recursive: true });
  for (const asset of [
    "bootstrap.sh",
    "tailscale-setup.sh",
    "motd",
    "user-data-stub.sh",
  ]) {
    const path = join(dir, asset);
    writeFileSync(path, readFileSync(path, "utf8") + "\n" + marker + "\n");
  }
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("explicit assets directory", () => {
  it("renders bootstrap, tailscale setup, user-data stub, and assets from the injected directory", () => {
    const assetsDir = customAssetsDir();

    expect(readAsset("motd", assetsDir)).toContain(marker);
    expect(renderBootstrap(USER_DATA_FIXTURE, assetsDir)).toContain(marker);
    expect(renderTailscaleSetupScript(TAILSCALE_FIXTURE, assetsDir)).toContain(
      marker,
    );
    expect(
      renderUserDataStub(USER_DATA_FIXTURE, STUB_ASSET_FIXTURE, assetsDir),
    ).toContain(marker);

    expect(renderBootstrap(USER_DATA_FIXTURE)).not.toContain(marker);
    expect(renderTailscaleSetupScript(TAILSCALE_FIXTURE)).not.toContain(marker);
    expect(
      renderUserDataStub(USER_DATA_FIXTURE, STUB_ASSET_FIXTURE),
    ).not.toContain(marker);
  });
});
