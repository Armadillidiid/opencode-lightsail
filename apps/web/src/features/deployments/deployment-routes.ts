export const deploymentListTarget = { to: "/" } as const;

export const newDeploymentTarget = { to: "/new" } as const;

export const deploymentProgressTarget = (id: string) =>
  ({
    to: "/deployments/$id",
    params: { id },
  }) as const;

export const deploymentDetailsPath = (id: string): string =>
  `/deployments/${encodeURIComponent(id)}`;
