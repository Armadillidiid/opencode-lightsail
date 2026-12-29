import {
  MAX_BACKUP_RETENTION_DAYS,
  TAILSCALE_HTTPS_PORTS,
} from "./constants.ts";

export interface IssueLike {
  readonly input?: unknown;
}

const formatChoices = (values: readonly (string | number)[]): string => {
  const choices = values.map(String);
  if (choices.length <= 1) {
    return choices[0] ?? "";
  }
  return `${choices.slice(0, -1).join(", ")}, or ${choices.at(-1)}`;
};

export const stringError = (key: string): string =>
  `Context "${key}" must be a string`;

export const invalidValue =
  (key: string, expected: string) =>
  (issue: IssueLike): string =>
    `Context "${key}" ${expected}, got "${String(issue.input)}"`;

export const invalidEnumValue =
  (key: string, expected: string) => (issue: IssueLike) =>
    typeof issue.input === "string"
      ? invalidValue(key, expected)(issue)
      : stringError(key);

export const backupRetentionError = (issue: IssueLike): string =>
  `Context "backupRetentionDays" must be an integer between 1 and ${MAX_BACKUP_RETENTION_DAYS}, got ${
    typeof issue.input === "string"
      ? JSON.stringify(issue.input)
      : String(issue.input)
  }`;

export const tailscaleHttpsPortError = (issue: IssueLike): string =>
  `Context "tailscaleHttpsPort" must be ${formatChoices(TAILSCALE_HTTPS_PORTS)}, got ${
    typeof issue.input === "string"
      ? JSON.stringify(issue.input)
      : String(issue.input)
  }`;
