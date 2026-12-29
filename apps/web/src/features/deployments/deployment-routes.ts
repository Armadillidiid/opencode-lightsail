export interface DeploymentListTarget {
  readonly to: "/";
}

export const deploymentListTarget = (): DeploymentListTarget => ({
  to: "/",
});

export interface NewDeploymentTarget {
  readonly to: "/new";
}

export const newDeploymentTarget = (): NewDeploymentTarget => ({
  to: "/new",
});

export interface DeploymentProgressTarget {
  readonly to: "/deployments/$id";
  readonly params: { readonly id: string };
}

export const deploymentProgressTarget = (
  id: string,
): DeploymentProgressTarget => ({
  to: "/deployments/$id",
  params: { id },
});

export const deploymentDetailsPath = (id: string): string =>
  `/deployments/${encodeURIComponent(id)}`;
