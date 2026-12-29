import { Effect } from "effect";
import type { DeploymentServiceService } from "../../src/deployments/service.ts";

export const UnusedDeploymentService: DeploymentServiceService = {
  create: () =>
    Effect.die(new Error("DeploymentService.create is not used in this test")),
  get: () =>
    Effect.die(new Error("DeploymentService.get is not used in this test")),
  list: () => Effect.succeed([]),
};
