import { EC2Client } from "@aws-sdk/client-ec2";
import {
  buildOpenCodeBazookApp,
  DEFAULT_ASSETS_DIR,
} from "../lib/app/build-app.ts";
import { deploymentEnvironmentSchema } from "../lib/config/environment.ts";

const environment = deploymentEnvironmentSchema.parse(process.env);
const ec2 = new EC2Client({ region: environment.region });

await buildOpenCodeBazookApp({
  environment,
  ec2Client: {
    send: async (command) => {
      const response = await ec2.send(command);
      return response;
    },
  },
  assetsDir: DEFAULT_ASSETS_DIR,
});
