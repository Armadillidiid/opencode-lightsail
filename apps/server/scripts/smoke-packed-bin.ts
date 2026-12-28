import assert from "node:assert/strict";
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempParent = existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir();
const tempRoot = mkdtempSync(join(tempParent, "connector-bin-smoke-"));
const packDir = join(tempRoot, "pack");
const extractDir = join(tempRoot, "extract");
const installDir = join(tempRoot, "install");
const artifactOnly = process.argv.includes("--artifact-only");

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const readDistFiles = (directory: string): string[] => {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...readDistFiles(fullPath));
    } else {
      files.push(fullPath);
    }
  }
  return files;
};

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("failed to allocate a loopback port"));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });

const waitForExit = (
  child: ChildProcess,
  timeoutMs: number,
): Promise<"exited" | "timeout"> =>
  Promise.race<"exited" | "timeout">([
    new Promise<"exited">((resolve) =>
      child.once("exit", () => resolve("exited")),
    ),
    delay(timeoutMs).then(() => "timeout"),
  ]);

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  if ((await waitForExit(child, 3000)) === "timeout") {
    child.kill("SIGKILL");
    await waitForExit(child, 3000);
  }
};

const verifyHandoff = async (binPath: string): Promise<void> => {
  const port = await getFreePort();
  const child = spawn(binPath, ["--yes"], {
    env: {
      ...process.env,
      CONNECTOR_WEB_ORIGIN: "https://app.example.com",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const childStdout = child.stdout;
  const childStderr = child.stderr;
  let stdout = "";
  let stderr = "";
  childStdout.setEncoding("utf8");
  childStderr.setEncoding("utf8");
  childStdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  childStderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  try {
    const deadline = Date.now() + 15000;
    while (!stdout.includes("Manual token: ")) {
      if (child.exitCode !== null) {
        throw new Error(
          "packed bin exited early with code " +
            String(child.exitCode) +
            ": " +
            stderr,
        );
      }
      if (Date.now() > deadline) {
        throw new Error("timed out waiting for packed bin handoff output");
      }
      await delay(50);
    }

    const lines = stdout.trim().split("\n");
    assert.equal(lines.length, 2, "stdout must be exactly two handoff lines");
    assert.ok(lines[0].startsWith("Connect URL: "));
    assert.ok(lines[1].startsWith("Manual token: "));
    const handoffUrl = new URL(lines[0].slice("Connect URL: ".length));
    assert.equal(handoffUrl.origin, "https://app.example.com");
    assert.equal(handoffUrl.pathname, "/connect");
    assert.equal(handoffUrl.search, "");
    const fragment = new URLSearchParams(handoffUrl.hash.slice(1));
    const token = fragment.get("token");
    assert.ok(token !== null && token.length > 0);
    assert.equal(fragment.get("port"), String(port));
    assert.equal(lines[1], "Manual token: " + token);
    assert.ok(stderr.includes("WARNING"));
    assert.ok(!stderr.includes(token), "token must not leak to stderr");

    // The listener is bound before the handoff is printed.
    const response = await fetch(
      "http://127.0.0.1:" + String(port) + "/health",
      { signal: AbortSignal.timeout(5000) },
    );
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes('"status":"ok"'));
  } finally {
    await stopChild(child);
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsePackedPackage = (
  text: string,
): Readonly<Record<string, unknown>> => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) {
    throw new Error("packed package.json must be a JSON object");
  }
  return value;
};

const readStringField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

const readRecordField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> | undefined => {
  const value = record[key];
  return isRecord(value) ? value : undefined;
};

const readArrayField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): readonly unknown[] | undefined => {
  const value = record[key];
  return Array.isArray(value) ? value : undefined;
};

try {
  mkdirSync(packDir);
  mkdirSync(extractDir);
  mkdirSync(installDir);

  execFileSync("pnpm", ["pack", "--pack-destination", packDir], {
    cwd: packageRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  assert.equal(tarballs.length, 1, "expected one packed tarball");
  const tarball = join(packDir, tarballs[0]);

  execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
  const extractedRoot = join(extractDir, "package");
  const packedText = readFileSync(join(extractedRoot, "package.json"), "utf8");
  const packed = parsePackedPackage(packedText);

  assert.notEqual(
    packed["private"],
    true,
    "packed package must be publishable",
  );
  const bin = readRecordField(packed, "bin");
  assert.equal(
    bin === undefined
      ? undefined
      : readStringField(bin, "opencode-bazook-connector"),
    "./dist/cli.mjs",
  );
  const files = readArrayField(packed, "files");
  assert.ok(files !== undefined && files.includes("dist"));
  assert.equal(
    readRecordField(packed, "exports"),
    undefined,
    "bin-only package must not declare an exports API surface",
  );
  const engines = readRecordField(packed, "engines");
  assert.equal(
    engines === undefined ? undefined : readStringField(engines, "node"),
    ">=24",
  );
  const publishConfig = readRecordField(packed, "publishConfig");
  assert.equal(
    publishConfig === undefined
      ? undefined
      : readStringField(publishConfig, "access"),
    "public",
  );
  const dependencies = readRecordField(packed, "dependencies") ?? {};
  assert.ok(
    !Object.hasOwn(dependencies, "@opencode-bazook/contracts"),
    "packed package must not depend on the private contracts workspace package",
  );
  assert.ok(
    !packedText.includes("workspace:"),
    "packed package metadata must not contain workspace protocol dependencies",
  );

  const serverPackage = parsePackedPackage(
    readFileSync(join(packageRoot, "package.json"), "utf8"),
  );
  const expectedVersion = readStringField(serverPackage, "version");
  assert.ok(
    expectedVersion !== undefined && expectedVersion.length > 0,
    "server package.json must declare a version",
  );
  assert.equal(
    readStringField(packed, "version"),
    expectedVersion,
    "packed manifest version must match the source package",
  );

  const cliPath = join(extractedRoot, "dist", "cli.mjs");
  assert.ok(existsSync(cliPath), "dist/cli.mjs must exist in tarball");
  const cliSource = readFileSync(cliPath, "utf8");
  assert.ok(
    cliSource.startsWith("#!/usr/bin/env node\n"),
    "built bin must preserve the node shebang",
  );
  const importedModules = new Set<string>();
  for (const file of readDistFiles(join(extractedRoot, "dist"))) {
    const source = readFileSync(file, "utf8");
    assert.ok(
      !source.includes("@opencode-bazook/contracts"),
      "built JS must bundle contracts instead of importing the workspace package",
    );
    assert.ok(
      !/from\s+["'][^"']+\.ts["']/.test(source),
      "built JS must not import TypeScript files",
    );
    for (const match of source.matchAll(
      /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g,
    )) {
      importedModules.add(match[1]);
    }
  }
  const runtimeDependencies = Object.keys(dependencies);
  assert.ok(
    runtimeDependencies.length > 0,
    "packed package must declare runtime dependencies",
  );
  for (const dependency of runtimeDependencies) {
    assert.ok(
      [...importedModules].some(
        (specifier) =>
          specifier === dependency || specifier.startsWith(dependency + "/"),
      ),
      "runtime dependency " + dependency + " must stay external in built JS",
    );
  }

  if (artifactOnly) {
    console.log("Packed artifact checks passed (install smoke skipped).");
  } else {
    writeFileSync(
      join(installDir, "package.json"),
      JSON.stringify({
        name: "connector-smoke-consumer",
        private: true,
        type: "module",
      }),
    );
    execFileSync(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        "--omit=dev",
        tarball,
      ],
      {
        cwd: installDir,
        encoding: "utf8",
        env: { ...process.env, npm_config_update_notifier: "false" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const binPath = join(
      installDir,
      "node_modules",
      ".bin",
      "opencode-bazook-connector",
    );
    assert.ok(existsSync(binPath), "installed bin symlink must exist");

    const invalidPort = spawnSync(binPath, ["--yes"], {
      encoding: "utf8",
      env: { ...process.env, PORT: "not-a-port" },
      timeout: 15000,
    });
    assert.equal(invalidPort.status, 1);
    assert.equal(invalidPort.stdout, "");
    assert.ok(invalidPort.stderr.includes("PORT"));
    assert.ok(
      invalidPort.stderr.includes(
        "Expected a string representing a finite number",
      ),
    );

    const unknownArg = spawnSync(binPath, ["--bogus"], {
      encoding: "utf8",
      env: { ...process.env, PORT: "51000" },
      timeout: 15000,
    });
    assert.equal(unknownArg.status, 2);
    assert.equal(unknownArg.stdout, "");
    assert.ok(unknownArg.stderr.includes("Unknown argument: --bogus"));

    const help = spawnSync(binPath, ["--help"], {
      encoding: "utf8",
      env: { ...process.env, PORT: "not-a-port" },
      timeout: 15000,
    });
    assert.equal(help.status, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.includes("Usage: opencode-bazook-connector"));
    assert.ok(help.stdout.includes("--yes"));
    assert.ok(help.stdout.includes("--open"));
    assert.ok(help.stdout.includes("--help"));
    assert.ok(help.stdout.includes("--version"));

    const version = spawnSync(binPath, ["--version"], {
      encoding: "utf8",
      env: { ...process.env, PORT: "not-a-port" },
      timeout: 15000,
    });
    assert.equal(version.status, 0);
    assert.equal(version.stderr, "");
    assert.equal(version.stdout, expectedVersion + "\n");

    await verifyHandoff(binPath);
    console.log("Packed bin smoke check passed.");
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
