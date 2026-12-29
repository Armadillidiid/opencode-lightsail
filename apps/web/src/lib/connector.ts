import type { ConnectorKeyValueStorage } from "@opencode-bazook/client-runtime";
import type { Duration } from "effect";
import { createConnectorHealth } from "#/lib/connector-health.ts";
import { createConnectorSchedules } from "#/lib/connector-schedules.ts";
import { createConnectorSession } from "#/lib/connector-session.ts";
import { createDeploymentAtoms } from "#/lib/deployment-atoms.ts";

export type { GetDeploymentArg } from "#/lib/deployment-atoms.ts";
export type { RevalidateConnectorArg } from "#/lib/connector-session.ts";

export interface ConnectorAtomsOptions {
  readonly sessionStorage?: ConnectorKeyValueStorage | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeout?: Duration.Input;
  readonly retryInterval?: Duration.Input;
  readonly healthInterval?: Duration.Input;
  readonly monitorInterval?: Duration.Input;
}

export const createConnectorAtoms = (options: ConnectorAtomsOptions = {}) => {
  const session = createConnectorSession({
    sessionStorage: options.sessionStorage,
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const health = createConnectorHealth(session.runtime, {
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const deployments = createDeploymentAtoms(session.runtime, {
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const schedules = createConnectorSchedules(session, health, {
    retryInterval: options.retryInterval,
    healthInterval: options.healthInterval,
    monitorInterval: options.monitorInterval,
  });

  return {
    runtime: session.runtime,
    stateAtom: session.stateAtom,
    healthStateAtom: health.healthStateAtom,
    healthPortAtom: health.healthPortAtom,
    retryAttemptsAtom: schedules.retryAttemptsAtom,
    awsIdentityAtom: deployments.awsIdentityAtom,
    listDeploymentsAtom: deployments.listDeploymentsAtom,
    createDeploymentAtom: deployments.createDeploymentAtom,
    getDeploymentAtom: deployments.getDeploymentAtom,
    deleteDeploymentAtom: deployments.deleteDeploymentAtom,
    revealDeploymentPasswordAtom: deployments.revealDeploymentPasswordAtom,
    initializeAtom: session.initializeAtom,
    authenticateAtom: session.authenticateAtom,
    probeHealthAtom: health.probeHealthAtom,
    revalidateAtom: session.revalidateAtom,
    monitorAtom: session.monitorAtom,
    disconnectAtom: session.disconnectAtom,
    controllerAtom: schedules.controllerAtom,
  };
};

const defaultAtoms = createConnectorAtoms();

export const connectorRuntime = defaultAtoms.runtime;
export const connectorStateAtom = defaultAtoms.stateAtom;
export const connectorHealthStateAtom = defaultAtoms.healthStateAtom;
export const connectorHealthPortAtom = defaultAtoms.healthPortAtom;
export const connectorRetryAttemptsAtom = defaultAtoms.retryAttemptsAtom;
export const connectorAwsIdentityAtom = defaultAtoms.awsIdentityAtom;
export const listDeploymentsAtom = defaultAtoms.listDeploymentsAtom;
export const createDeploymentAtom = defaultAtoms.createDeploymentAtom;
export const getDeploymentAtom = defaultAtoms.getDeploymentAtom;
export const deleteDeploymentAtom = defaultAtoms.deleteDeploymentAtom;
export const revealDeploymentPasswordAtom =
  defaultAtoms.revealDeploymentPasswordAtom;
export const initializeConnectorAtom = defaultAtoms.initializeAtom;
export const authenticateConnectorAtom = defaultAtoms.authenticateAtom;
export const probeConnectorHealthAtom = defaultAtoms.probeHealthAtom;
export const revalidateConnectorAtom = defaultAtoms.revalidateAtom;
export const monitorConnectorAtom = defaultAtoms.monitorAtom;
export const disconnectConnectorAtom = defaultAtoms.disconnectAtom;
export const connectorControllerAtom = defaultAtoms.controllerAtom;
