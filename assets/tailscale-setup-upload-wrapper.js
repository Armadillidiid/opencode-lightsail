"use strict";

// Checked-in CommonJS Lambda entry wrapper copied to the asset root as
// index.js. The deployed asset directory has no package.json, so .js is
// CommonJS and require() resolves the AWS SDK v3 clients from the Lambda
// runtime NODE_PATH. It loads sibling config.json and the checked-in
// handler.ts (executed via Node.js native TypeScript type stripping).
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const S3 = require("@aws-sdk/client-s3");
const SSM = require("@aws-sdk/client-ssm");
const { createHandler } = require("./handler.ts");

const config = JSON.parse(readFileSync(join(__dirname, "config.json"), "utf8"));

module.exports = { handler: createHandler(config, S3, SSM) };
