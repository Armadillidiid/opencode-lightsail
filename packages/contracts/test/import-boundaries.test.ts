import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const packagePaths = {
  "@opencode-bazook/contracts": "packages/contracts",
  "@opencode-bazook/client-runtime": "packages/client-runtime",
  "@opencode-bazook/infra": "packages/infra",
  "@opencode-bazook/server": "apps/server",
  "@opencode-bazook/web": "apps/web",
} as const;

const packageNames: ReadonlyArray<keyof typeof packagePaths> = [
  "@opencode-bazook/contracts",
  "@opencode-bazook/client-runtime",
  "@opencode-bazook/infra",
  "@opencode-bazook/server",
  "@opencode-bazook/web",
];

const expectedClientRuntimeSubpaths = [
  "./connector/connection",
  "./connector/credentials",
  "./connector/failure",
  "./connector/health",
  "./connector/http",
  "./connector/http-cache",
  "./connector/lifecycle",
  "./connector/schedules",
  "./connector/session",
  "./connector/session-state",
  "./connector/storage",
] as const;

const expectedWorkspaceDependencies: Readonly<
  Record<keyof typeof packagePaths, ReadonlyArray<string>>
> = {
  "@opencode-bazook/contracts": [],
  "@opencode-bazook/client-runtime": [
    "dependencies:@opencode-bazook/contracts",
  ],
  "@opencode-bazook/infra": [],
  "@opencode-bazook/server": [
    "devDependencies:@opencode-bazook/contracts",
    "devDependencies:@opencode-bazook/infra",
  ],
  "@opencode-bazook/web": [
    "dependencies:@opencode-bazook/client-runtime",
    "dependencies:@opencode-bazook/contracts",
  ],
};

const allowedWorkspaceImports: Readonly<
  Record<keyof typeof packagePaths, ReadonlyArray<string>>
> = {
  "@opencode-bazook/contracts": [],
  "@opencode-bazook/client-runtime": ["@opencode-bazook/contracts"],
  "@opencode-bazook/infra": [],
  "@opencode-bazook/server": [
    "@opencode-bazook/contracts",
    "@opencode-bazook/infra",
  ],
  "@opencode-bazook/web": [
    "@opencode-bazook/client-runtime",
    "@opencode-bazook/contracts",
  ],
};

const dependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const sourceFilePattern = /\.[cm]?[tj]sx?$/;
const testFilePattern = /\.test\.[cm]?[tj]sx?$/;
const importSpecifierPattern =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\r\n]+)\1/g;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readPackageJson = (
  packageName: keyof typeof packagePaths,
): Readonly<Record<string, unknown>> => {
  const packageJsonPath = resolve(
    repoRoot,
    packagePaths[packageName],
    "package.json",
  );
  const value: unknown = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  if (!isRecord(value)) {
    throw new Error(packageJsonPath + " must contain a JSON object");
  }
  return value;
};

const readDependencySection = (
  packageJson: Readonly<Record<string, unknown>>,
  section: (typeof dependencySections)[number],
): Readonly<Record<string, unknown>> => {
  const value = packageJson[section];
  return isRecord(value) ? value : {};
};

const listWorkspaceDependencies = (
  packageName: keyof typeof packagePaths,
): ReadonlyArray<string> => {
  const packageJson = readPackageJson(packageName);
  const dependencies: string[] = [];
  for (const section of dependencySections) {
    for (const [name, version] of Object.entries(
      readDependencySection(packageJson, section),
    )) {
      if (
        name.startsWith("@opencode-bazook/") ||
        (typeof version === "string" && version.startsWith("workspace:"))
      ) {
        dependencies.push(section + ":" + name);
      }
    }
  }
  return dependencies.sort();
};

const listSourceFiles = (directory: string): ReadonlyArray<string> => {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(entryPath));
    } else if (sourceFilePattern.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
};

const stripComments = (source: string): string => {
  let result = "";
  let index = 0;
  let quote: "'" | '"' | "`" | undefined;
  let inLineComment = false;
  let inBlockComment = false;
  while (index < source.length) {
    const char = source.charAt(index);
    const next = source.charAt(index + 1);
    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
        result += char;
      }
      index += 1;
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index += 2;
      } else {
        if (char === "\n") {
          result += char;
        }
        index += 1;
      }
      continue;
    }
    if (quote !== undefined) {
      result += char;
      if (char === "\\" && index + 1 < source.length) {
        result += next;
        index += 2;
        continue;
      }
      if (char === quote) {
        quote = undefined;
      }
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      inLineComment = true;
      index += 2;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      index += 2;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
    }
    result += char;
    index += 1;
  }
  return result;
};

const findImports = (
  filePath: string,
): ReadonlyArray<{ readonly specifier: string; readonly line: number }> => {
  const source = stripComments(readFileSync(filePath, "utf8"));
  const imports: Array<{ readonly specifier: string; readonly line: number }> =
    [];
  for (const match of source.matchAll(importSpecifierPattern)) {
    const specifier = match[2];
    const line = source.slice(0, match.index).split("\n").length;
    imports.push({ specifier, line });
  }
  return imports;
};

const isInside = (parent: string, child: string): boolean => {
  const childRelative = relative(parent, child);
  return (
    childRelative !== "" &&
    childRelative !== ".." &&
    !childRelative.startsWith(".." + sep) &&
    !isAbsolute(childRelative)
  );
};

const scopedPackageName = (specifier: string): string | undefined => {
  const match = /^(@[^/]+\/[^/]+)/.exec(specifier);
  return match === null ? undefined : match[1];
};

const isPackageOrSubpath = (specifier: string, packageName: string): boolean =>
  specifier === packageName || specifier.startsWith(packageName + "/");

const strictBareImportRules: Partial<
  Record<keyof typeof packagePaths, (specifier: string) => boolean>
> = {
  "@opencode-bazook/contracts": (specifier) =>
    isPackageOrSubpath(specifier, "effect"),
  "@opencode-bazook/client-runtime": (specifier) =>
    isPackageOrSubpath(specifier, "effect") ||
    isPackageOrSubpath(specifier, "@opencode-bazook/contracts"),
};

const testOnlyBareImportAllowances: ReadonlyArray<string> = [
  "@effect/vitest",
  "vitest",
];

const isTestFile = (filePath: string): boolean =>
  testFilePattern.test(basename(filePath));

const isTestOnlyBareImport = (specifier: string): boolean =>
  testOnlyBareImportAllowances.some((allowed) =>
    isPackageOrSubpath(specifier, allowed),
  );

const listPackageSourceFiles = (
  packageName: keyof typeof packagePaths,
): ReadonlyArray<string> => {
  const packageRoot = resolve(repoRoot, packagePaths[packageName]);
  const sourceRoot = resolve(packageRoot, "src");
  return packageName === "@opencode-bazook/infra"
    ? [
        ...listSourceFiles(resolve(packageRoot, "lib")),
        ...listSourceFiles(resolve(packageRoot, "bin")),
      ]
    : listSourceFiles(sourceRoot);
};

const findImportBoundaryViolations = (
  packageName: keyof typeof packagePaths,
  sourceFiles: ReadonlyArray<string>,
  options: { readonly testFile: boolean },
): ReadonlyArray<string> => {
  const packageRoot = resolve(repoRoot, packagePaths[packageName]);
  const sourceRoot = resolve(packageRoot, "src");
  const allowedWorkspace = allowedWorkspaceImports[packageName];
  const strictBareImportRule = strictBareImportRules[packageName];
  const violations: string[] = [];

  for (const filePath of sourceFiles) {
    for (const { specifier, line } of findImports(filePath)) {
      const location =
        relative(repoRoot, filePath).replaceAll(sep, "/") + ":" + String(line);

      if (specifier.startsWith(".")) {
        const target = resolve(dirname(filePath), specifier);
        if (!isInside(packageRoot, target)) {
          violations.push(
            location + " imports outside its package: " + specifier,
          );
        }
        continue;
      }

      if (specifier.startsWith("#/")) {
        if (packageName !== "@opencode-bazook/web") {
          violations.push(
            location + " uses an unsupported alias: " + specifier,
          );
          continue;
        }
        const target = resolve(sourceRoot, specifier.slice(2));
        if (!isInside(sourceRoot, target)) {
          violations.push(
            location + " resolves an alias outside web src: " + specifier,
          );
        }
        continue;
      }

      if (
        specifier.startsWith("/") ||
        specifier.startsWith("file:") ||
        specifier.startsWith("apps/") ||
        specifier.startsWith("packages/")
      ) {
        violations.push(
          location + " uses a non-package import path: " + specifier,
        );
        continue;
      }

      const workspacePackage = scopedPackageName(specifier);
      if (
        workspacePackage !== undefined &&
        workspacePackage.startsWith("@opencode-bazook/")
      ) {
        if (!allowedWorkspace.includes(workspacePackage)) {
          violations.push(
            location + " imports forbidden workspace package: " + specifier,
          );
        }
        continue;
      }

      if (
        strictBareImportRule !== undefined &&
        !strictBareImportRule(specifier) &&
        !(options.testFile && isTestOnlyBareImport(specifier))
      ) {
        violations.push(location + " imports disallowed module: " + specifier);
      }
    }
  }
  return violations;
};

const findSourceBoundaryViolations = (
  packageName: keyof typeof packagePaths,
): ReadonlyArray<string> =>
  findImportBoundaryViolations(
    packageName,
    listPackageSourceFiles(packageName).filter(
      (filePath) => !isTestFile(filePath),
    ),
    { testFile: false },
  );

const findTestBoundaryViolations = (
  packageName: keyof typeof packagePaths,
): ReadonlyArray<string> =>
  findImportBoundaryViolations(
    packageName,
    listPackageSourceFiles(packageName).filter(isTestFile),
    { testFile: true },
  );

describe("workspace import boundaries", () => {
  it("keeps package manifests pointed in the allowed dependency direction", () => {
    const violations: string[] = [];
    for (const packageName of packageNames) {
      const actual = listWorkspaceDependencies(packageName);
      const expected = [...expectedWorkspaceDependencies[packageName]].sort();
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        violations.push(
          packageName +
            " workspace dependencies were " +
            JSON.stringify(actual) +
            ", expected " +
            JSON.stringify(expected),
        );
      }
    }
    expect(violations).toEqual([]);
  });

  it("exposes client-runtime as explicit connector subpaths without a root barrel", () => {
    const clientRuntime = readPackageJson("@opencode-bazook/client-runtime");
    const exports = clientRuntime.exports;
    expect(isRecord(exports)).toBe(true);
    if (!isRecord(exports)) {
      return;
    }
    expect(Object.keys(exports).sort()).toEqual(
      [...expectedClientRuntimeSubpaths].sort(),
    );
    for (const subpath of expectedClientRuntimeSubpaths) {
      expect(exports[subpath]).toBe(
        "./src/connector/" + subpath.slice("./connector/".length) + ".ts",
      );
    }
  });

  it("imports client-runtime through explicit subpaths in web sources", () => {
    const packageName = "@opencode-bazook/client-runtime";
    const allowedSpecifiers = new Set(
      expectedClientRuntimeSubpaths.map(
        (subpath) => packageName + "/" + subpath.slice(2),
      ),
    );
    const violations: string[] = [];
    for (const filePath of listSourceFiles(resolve(repoRoot, "apps/web/src"))) {
      for (const { specifier, line } of findImports(filePath)) {
        if (!isPackageOrSubpath(specifier, packageName)) {
          continue;
        }
        if (!allowedSpecifiers.has(specifier)) {
          violations.push(
            relative(repoRoot, filePath).replaceAll(sep, "/") +
              ":" +
              String(line) +
              " imports " +
              specifier +
              " instead of an explicit client-runtime subpath",
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("limits shared package runtime dependencies to their allowed direction", () => {
    const contracts = readPackageJson("@opencode-bazook/contracts");
    expect(
      Object.keys(readDependencySection(contracts, "dependencies")).sort(),
    ).toEqual(["effect"]);

    const clientRuntime = readPackageJson("@opencode-bazook/client-runtime");
    expect(
      Object.keys(readDependencySection(clientRuntime, "dependencies")).sort(),
    ).toEqual(["@opencode-bazook/contracts", "effect"]);
  });

  it("keeps contracts limited to effect and local files", () => {
    expect(findSourceBoundaryViolations("@opencode-bazook/contracts")).toEqual(
      [],
    );
  });

  it("keeps client-runtime browser-safe and limited to effect, contracts, and local files", () => {
    expect(
      findSourceBoundaryViolations("@opencode-bazook/client-runtime"),
    ).toEqual([]);
  });

  it("keeps web from importing apps/server", () => {
    expect(findSourceBoundaryViolations("@opencode-bazook/web")).toEqual([]);
  });

  it("keeps infra from importing other workspace packages or apps", () => {
    expect(findSourceBoundaryViolations("@opencode-bazook/infra")).toEqual([]);
  });

  it("keeps server from importing apps/web or client-runtime", () => {
    expect(findSourceBoundaryViolations("@opencode-bazook/server")).toEqual([]);
  });

  it("keeps colocated test files within workspace and test-only import allowances", () => {
    const violations = packageNames.flatMap((packageName) =>
      findTestBoundaryViolations(packageName),
    );
    expect(violations).toEqual([]);
  });
});
