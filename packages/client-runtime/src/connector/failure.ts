import {
  ConnectorConflict,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorUnauthorized,
  type ConnectorConflictKind,
  type ConnectorForbiddenReason,
  type ConnectorUnauthorizedReason,
  type PasswordRevealUnavailableReason,
} from "@opencode-bazook/contracts";
import { Cause, Schema } from "effect";
import { HttpClientError } from "effect/http";

export {
  ConnectorConflict,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorUnauthorized,
} from "@opencode-bazook/contracts";

export class ConnectorUnreachable extends Schema.TaggedError<ConnectorUnreachable>()(
  "ConnectorUnreachable",
  {
    message: Schema.String,
  },
) {}

export class ConnectorTimeout extends Schema.TaggedError<ConnectorTimeout>()(
  "ConnectorTimeout",
  {
    message: Schema.String,
  },
) {}

export class ConnectorProtocolError extends Schema.TaggedError<ConnectorProtocolError>()(
  "ConnectorProtocolError",
  {
    message: Schema.String,
    status: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export type ConnectorContractError =
  | ConnectorUnauthorized
  | ConnectorForbidden
  | ConnectorInvalidRequest
  | ConnectorNotFound
  | ConnectorConflict
  | ConnectorPasswordRevealUnavailable;

export type ConnectorClientError =
  | ConnectorContractError
  | ConnectorUnreachable
  | ConnectorTimeout
  | ConnectorProtocolError;

const DeclaredContractErrorClasses = [
  ConnectorUnauthorized,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorConflict,
  ConnectorPasswordRevealUnavailable,
] as const;

export const isDeclaredContractError = (
  error: unknown,
): error is ConnectorContractError =>
  DeclaredContractErrorClasses.some(
    (ErrorClass) => error instanceof ErrorClass,
  );

export const isConnectorClientError = (
  error: unknown,
): error is ConnectorClientError =>
  isDeclaredContractError(error) ||
  error instanceof ConnectorUnreachable ||
  error instanceof ConnectorTimeout ||
  error instanceof ConnectorProtocolError;

export type ConnectorFailureCategory =
  | "unreachable"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "invalid_request"
  | "not_found"
  | "conflict"
  | "password_reveal_unavailable"
  | "protocol"
  | "unknown";

export interface ConnectorUnreachableFailure {
  readonly category: "unreachable";
  readonly message: string;
}

export interface ConnectorTimeoutFailure {
  readonly category: "timeout";
  readonly message: string;
}

export interface ConnectorUnauthorizedFailure {
  readonly category: "unauthorized";
  readonly message: string;
  readonly reason: ConnectorUnauthorizedReason;
}

export interface ConnectorForbiddenFailure {
  readonly category: "forbidden";
  readonly message: string;
  readonly reason: ConnectorForbiddenReason;
}

export interface ConnectorInvalidRequestFailure {
  readonly category: "invalid_request";
  readonly message: string;
  readonly kind?: string;
}

export interface ConnectorNotFoundFailure {
  readonly category: "not_found";
  readonly message: string;
  readonly kind?: string;
}

export interface ConnectorConflictFailure {
  readonly category: "conflict";
  readonly message: string;
  readonly kind?: ConnectorConflictKind;
}

export interface ConnectorPasswordRevealUnavailableFailure {
  readonly category: "password_reveal_unavailable";
  readonly message: string;
  readonly reason: PasswordRevealUnavailableReason;
}

export interface ConnectorProtocolFailure {
  readonly category: "protocol";
  readonly message: string;
  readonly status?: number;
}

export interface ConnectorUnknownFailure {
  readonly category: "unknown";
  readonly message: string;
}

export type ConnectorFailure =
  | ConnectorUnreachableFailure
  | ConnectorTimeoutFailure
  | ConnectorUnauthorizedFailure
  | ConnectorForbiddenFailure
  | ConnectorInvalidRequestFailure
  | ConnectorNotFoundFailure
  | ConnectorConflictFailure
  | ConnectorPasswordRevealUnavailableFailure
  | ConnectorProtocolFailure
  | ConnectorUnknownFailure;

const UnknownFailureMessage = "Connector request failed";

export const classifyConnectorFailure = (error: unknown): ConnectorFailure => {
  if (!isConnectorClientError(error)) {
    return { category: "unknown", message: UnknownFailureMessage };
  }
  if (error instanceof ConnectorUnreachable) {
    return { category: "unreachable", message: error.message };
  }
  if (error instanceof ConnectorTimeout) {
    return { category: "timeout", message: error.message };
  }
  if (error instanceof ConnectorProtocolError) {
    return {
      category: "protocol",
      message: error.message,
      ...(error.status === undefined ? {} : { status: error.status }),
    };
  }
  if (error instanceof ConnectorUnauthorized) {
    return {
      category: "unauthorized",
      message: error.message,
      reason: error.reason,
    };
  }
  if (error instanceof ConnectorForbidden) {
    return {
      category: "forbidden",
      message: error.message,
      reason: error.reason,
    };
  }
  if (error instanceof ConnectorInvalidRequest) {
    return {
      category: "invalid_request",
      message: error.message,
      ...(error.kind === undefined ? {} : { kind: error.kind }),
    };
  }
  if (error instanceof ConnectorNotFound) {
    return {
      category: "not_found",
      message: error.message,
      ...(error.kind === undefined ? {} : { kind: error.kind }),
    };
  }
  if (error instanceof ConnectorConflict) {
    return {
      category: "conflict",
      message: error.message,
      ...(error.kind === undefined ? {} : { kind: error.kind }),
    };
  }
  if (error instanceof ConnectorPasswordRevealUnavailable) {
    return {
      category: "password_reveal_unavailable",
      message: error.message,
      reason: error.reason,
    };
  }
  return { category: "unknown", message: UnknownFailureMessage };
};

const protocolErrorCause = (error: unknown): string => {
  if (HttpClientError.isHttpClientError(error)) {
    return error.reason._tag;
  }
  if (Schema.isSchemaError(error)) {
    return "SchemaError";
  }
  if (error instanceof Error) {
    return error.name;
  }
  return typeof error;
};

const protocolError = (
  message: string,
  error: unknown,
  status?: number,
): ConnectorProtocolError =>
  new ConnectorProtocolError({
    message,
    ...(status === undefined ? {} : { status }),
    cause: protocolErrorCause(error),
  });

const contractErrorForStatus = (
  status: number,
): ConnectorContractError | undefined => {
  switch (status) {
    case 400:
      return new ConnectorInvalidRequest({
        message: "Connector rejected the request as invalid",
      });
    case 401:
      return new ConnectorUnauthorized({
        message: "Connector rejected the bearer token",
        reason: "invalid_credential",
      });
    case 403:
      return new ConnectorForbidden({
        message: "Connector rejected the request",
        reason: "origin_not_allowed",
      });
    case 404:
      return new ConnectorNotFound({
        message: "Connector resource was not found",
      });
    case 409:
      return new ConnectorConflict({
        message: "Connector reported a conflict",
      });
    default:
      return undefined;
  }
};

export const decodeConnectorError = (error: unknown): ConnectorClientError => {
  if (isDeclaredContractError(error)) {
    return error;
  }
  if (
    error instanceof ConnectorUnreachable ||
    error instanceof ConnectorTimeout ||
    error instanceof ConnectorProtocolError
  ) {
    return error;
  }
  if (HttpClientError.isHttpClientError(error)) {
    const reason = error.reason;
    switch (reason._tag) {
      case "TransportError":
        if (Cause.isTimeoutError(reason.cause)) {
          return new ConnectorTimeout({
            message: "Connector request timed out",
          });
        }
        return new ConnectorUnreachable({
          message: "Connector is unreachable",
        });
      case "StatusCodeError": {
        const status = reason.response.status;
        const contractError = contractErrorForStatus(status);
        if (contractError !== undefined) {
          return contractError;
        }
        return protocolError(
          `Connector returned unexpected status ${status}`,
          reason,
          status,
        );
      }
      case "DecodeError":
      case "EmptyBodyError":
        return protocolError(
          "Connector response could not be decoded",
          reason,
          error.response?.status,
        );
      case "EncodeError":
        return protocolError("Connector request could not be encoded", reason);
      case "InvalidUrlError":
        return protocolError("Connector URL is invalid", reason);
    }
  }
  if (Schema.isSchemaError(error)) {
    return protocolError(
      "Connector response did not match the contract",
      error,
    );
  }
  return protocolError("Connector request failed", error);
};
