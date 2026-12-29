import {
  DefaultConnectorPort,
  parseConnectorPortInput,
  parseConnectorTokenString,
} from "@opencode-bazook/client-runtime/connector/credentials";
import { Option } from "effect";

export { parseConnectorPortInput };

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

export type TokenInputResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly message: string };

export const parseConnectorTokenInput = (value: string): TokenInputResult => {
  const token = Option.getOrUndefined(parseConnectorTokenString(value.trim()));
  if (token === undefined) {
    return { ok: false, message: "Connector token format is invalid" };
  }
  return { ok: true, token };
};
