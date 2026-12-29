import {
  PasswordRevealPermissionGuidance,
  type DeploymentEventLevel,
  type DeploymentPasswordReveal,
  type PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";
import type { SecretsParameterReadResult } from "./ssm.ts";

const passwordLinePrefix = "OPENCODE_PASSWORD=";

/**
 * Parse only the OPENCODE_PASSWORD= line from the Secrets parameter value,
 * matching read_opencode_password in opencode-common.sh (first matching line,
 * CR stripped). Returns undefined when the line is absent or empty.
 */
export const parseOpenCodePassword = (value: string): string | undefined => {
  const line = value
    .split("\n")
    .find((entry) => entry.startsWith(passwordLinePrefix));
  if (line === undefined) {
    return undefined;
  }
  const password = line.slice(passwordLinePrefix.length).replaceAll("\r", "");
  return password.length === 0 ? undefined : password;
};

export type RevealUnavailableReason = Exclude<
  PasswordRevealUnavailableReason,
  "already_revealed"
>;

/**
 * In-memory reveal state for one Deployment record. A single tagged value
 * prevents impossible combinations of availability, secret presence, and
 * unavailable reasons; snapshots derive the non-secret contract state from it.
 */
export type RevealSlot =
  | { readonly kind: "available"; readonly password: string }
  | { readonly kind: "revealed" }
  | { readonly kind: "unavailable"; readonly reason: RevealUnavailableReason };

export const InitialRevealSlot: RevealSlot = {
  kind: "unavailable",
  reason: "not_succeeded",
};

export const passwordRevealOf = (
  slot: RevealSlot,
): DeploymentPasswordReveal => {
  switch (slot.kind) {
    case "available":
      return { available: true };
    case "revealed":
      return { available: false, reason: "already_revealed" };
    case "unavailable":
      return { available: false, reason: slot.reason };
  }
};

export interface RevealResolution {
  readonly slot: RevealSlot;
  readonly eventLevel: DeploymentEventLevel;
  readonly eventMessage: string;
}

type ResolvedUnavailableReason = Exclude<
  RevealUnavailableReason,
  "not_succeeded"
>;

const unavailableResolution = (
  reason: ResolvedUnavailableReason,
): RevealResolution => {
  const slot: RevealSlot = { kind: "unavailable", reason };
  switch (reason) {
    case "existing_parameter":
      return {
        slot,
        eventLevel: "info",
        eventMessage:
          "Password reveal is unavailable because the Secrets parameter already existed before this deployment. Use the existing Secrets parameter, SSM, or MOTD to retrieve the OpenCode password.",
      };
    case "permission_denied":
      return {
        slot,
        eventLevel: "warn",
        eventMessage:
          "Password reveal is unavailable because the Local connector could not read the Secrets parameter. " +
          PasswordRevealPermissionGuidance,
      };
    case "unavailable":
      return {
        slot,
        eventLevel: "warn",
        eventMessage:
          "Password reveal is unavailable because the newly generated password could not be read from the Secrets parameter. " +
          PasswordRevealPermissionGuidance,
      };
  }
};

const availableResolution = (password: string): RevealResolution => ({
  slot: { kind: "available", password },
  eventLevel: "info",
  eventMessage: "One-time password reveal is available for this deployment.",
});

export type RevealPrecheck =
  | { readonly kind: "fresh" }
  | { readonly kind: "resolved"; readonly resolution: RevealResolution };

export const precheckReveal = (
  result: SecretsParameterReadResult,
): RevealPrecheck => {
  switch (result.status) {
    case "not_found":
      return { kind: "fresh" };
    case "found":
      return {
        kind: "resolved",
        resolution: unavailableResolution("existing_parameter"),
      };
    case "permission_denied":
      return {
        kind: "resolved",
        resolution: unavailableResolution("permission_denied"),
      };
    case "unavailable":
      return {
        kind: "resolved",
        resolution: unavailableResolution("unavailable"),
      };
  }
};

export const resolveRevealAfterRead = (
  result: SecretsParameterReadResult,
): RevealResolution => {
  switch (result.status) {
    case "found": {
      const password = parseOpenCodePassword(result.value);
      return password === undefined
        ? unavailableResolution("unavailable")
        : availableResolution(password);
    }
    case "permission_denied":
      return unavailableResolution("permission_denied");
    case "not_found":
    case "unavailable":
      return unavailableResolution("unavailable");
  }
};

export type RevealOutcome =
  | { readonly kind: "revealed"; readonly password: string }
  | {
      readonly kind: "unavailable";
      readonly reason: PasswordRevealUnavailableReason;
    };

export const consumeRevealSlot = (
  slot: RevealSlot,
): { readonly nextSlot: RevealSlot; readonly outcome: RevealOutcome } => {
  switch (slot.kind) {
    case "available":
      return {
        nextSlot: { kind: "revealed" },
        outcome: { kind: "revealed", password: slot.password },
      };
    case "revealed":
      return {
        nextSlot: slot,
        outcome: { kind: "unavailable", reason: "already_revealed" },
      };
    case "unavailable":
      return {
        nextSlot: slot,
        outcome: { kind: "unavailable", reason: slot.reason },
      };
  }
};

export const revealUnavailableMessage = (
  reason: PasswordRevealUnavailableReason,
): string => {
  switch (reason) {
    case "not_succeeded":
      return "Deployment has not succeeded; password reveal is not available";
    case "existing_parameter":
      return "Password reveal is unavailable because the Secrets parameter already existed before this deployment";
    case "permission_denied":
      return "Password reveal is unavailable because access to the Secrets parameter was denied";
    case "unavailable":
      return "Password reveal is unavailable";
    case "already_revealed":
      return "Password reveal is no longer available";
  }
};
