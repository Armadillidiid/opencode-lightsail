import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
} from "@opencode-bazook/contracts";
import {
  DeploymentConflict,
  DeploymentInvalidRequest,
  DeploymentNotFound,
  RevealUnavailable,
} from "../deployments/errors.ts";

export const toConnectorInvalidRequest = (
  error: DeploymentInvalidRequest,
): ConnectorInvalidRequest =>
  new ConnectorInvalidRequest({
    message: error.message,
    kind: "validation",
  });

export const toConnectorNotFound = (
  error: DeploymentNotFound,
): ConnectorNotFound =>
  new ConnectorNotFound({
    message: error.message,
    kind: "deployment",
  });

export const toConnectorConflict = (
  error: DeploymentConflict,
): ConnectorConflict =>
  new ConnectorConflict({
    message: error.message,
    kind: error.kind,
  });

export const toConnectorPasswordRevealUnavailable = (
  error: RevealUnavailable,
): ConnectorPasswordRevealUnavailable =>
  new ConnectorPasswordRevealUnavailable({
    message: error.message,
    reason: error.reason,
  });

export const toConnectorCreateDeploymentError = (
  error: DeploymentInvalidRequest | DeploymentConflict,
): ConnectorInvalidRequest | ConnectorConflict =>
  error instanceof DeploymentInvalidRequest
    ? toConnectorInvalidRequest(error)
    : toConnectorConflict(error);

export const toConnectorDeleteDeploymentError = (
  error: DeploymentNotFound | DeploymentConflict,
): ConnectorNotFound | ConnectorConflict =>
  error instanceof DeploymentNotFound
    ? toConnectorNotFound(error)
    : toConnectorConflict(error);

export const toConnectorRevealDeploymentPasswordError = (
  error: DeploymentNotFound | RevealUnavailable,
): ConnectorNotFound | ConnectorPasswordRevealUnavailable =>
  error instanceof DeploymentNotFound
    ? toConnectorNotFound(error)
    : toConnectorPasswordRevealUnavailable(error);
