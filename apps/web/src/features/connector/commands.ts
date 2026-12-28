import {
  DefaultConnectorPort,
  isValidConnectorPort,
} from "@opencode-bazook/client-runtime";

export type PackageManagerId = "npm" | "pnpm" | "yarn" | "bun" | "nub" | "vp";

export interface PackageManagerOption {
  readonly id: PackageManagerId;
  readonly label: string;
}

export const packageManagerOptions: readonly PackageManagerOption[] = [
  { id: "npm", label: "npm" },
  { id: "pnpm", label: "pnpm" },
  { id: "yarn", label: "yarn" },
  { id: "bun", label: "bun" },
  { id: "nub", label: "nub" },
  { id: "vp", label: "vp" },
];

export const defaultPackageManager: PackageManagerId = "npm";

export const defaultConnectorPort = DefaultConnectorPort;

const packageManagerCommands: Record<PackageManagerId, string> = {
  npm: "npx @opencode-bazook/server",
  pnpm: "pnpm dlx @opencode-bazook/server",
  yarn: "yarn dlx @opencode-bazook/server",
  bun: "bunx @opencode-bazook/server",
  nub: "nubx @opencode-bazook/server",
  vp: "vp dlx @opencode-bazook/server",
};

export const isPackageManagerId = (value: unknown): value is PackageManagerId =>
  typeof value === "string" &&
  packageManagerOptions.some((option) => option.id === value);

export const buildConnectorCommand = (
  manager: PackageManagerId,
  port: number = defaultConnectorPort,
): string => {
  const base = packageManagerCommands[manager];
  return port === defaultConnectorPort ? base : `${base} --port ${port}`;
};

export type PortInputResult =
  | { readonly ok: true; readonly port: number }
  | { readonly ok: false; readonly message: string };

const PortInputPattern = /^[1-9][0-9]{0,4}$/;

export const parseConnectorPortInput = (value: string): PortInputResult => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Enter a port between 1 and 65535." };
  }
  if (!PortInputPattern.test(trimmed)) {
    return {
      ok: false,
      message: "Port must be a whole number between 1 and 65535.",
    };
  }
  const port = Number(trimmed);
  if (!isValidConnectorPort(port)) {
    return {
      ok: false,
      message: "Port must be a whole number between 1 and 65535.",
    };
  }
  return { ok: true, port };
};
