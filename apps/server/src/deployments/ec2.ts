import { EC2Client } from "@aws-sdk/client-ec2";
import type { Ec2ClientLike } from "@opencode-bazook/infra";
import {
  createCredentialsProvider,
  type AwsClientConfig,
} from "../aws/client.ts";

export const createDefaultEc2Client = ({
  region,
  profile,
}: AwsClientConfig): Ec2ClientLike => {
  const client = new EC2Client({
    region,
    credentials: createCredentialsProvider(profile),
  });
  return {
    send: async (command) => {
      const response = await client.send(command);
      return response;
    },
  };
};
