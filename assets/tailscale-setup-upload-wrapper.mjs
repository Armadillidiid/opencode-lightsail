// Checked-in ESM Lambda entry wrapper copied to the asset root as
// index.mjs. The deployed package contains only plain ESM JavaScript
// (index.mjs, handler.mjs) and config.json, with no package.json or
// TypeScript source, so Node.js runs it without type stripping.
// createRequire resolves the AWS SDK v3 clients from the Lambda runtime
// NODE_PATH through CommonJS resolution.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHandler } from "./handler.mjs";

const require = createRequire(import.meta.url);
const S3 = require("@aws-sdk/client-s3");
const SSM = require("@aws-sdk/client-ssm");
const Lightsail = require("@aws-sdk/client-lightsail");

const config = JSON.parse(
  readFileSync(new URL("./config.json", import.meta.url), "utf8"),
);

export const handler = createHandler(config, S3, SSM, Lightsail);
