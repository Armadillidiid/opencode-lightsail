import { Schema } from "effect";
import { DeploymentErrorKind } from "@opencode-bazook/contracts";
import { errorMessage } from "../aws/client.ts";

export class CdkToolkitError extends Schema.TaggedError<CdkToolkitError>()(
  "CdkToolkitError",
  {
    kind: DeploymentErrorKind,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const mapToolkitError =
  (kind: DeploymentErrorKind, prefix: string, preserveExisting = true) =>
  (error: unknown): CdkToolkitError =>
    preserveExisting && error instanceof CdkToolkitError
      ? error
      : new CdkToolkitError({
          kind,
          message: prefix + errorMessage(error),
          cause: error,
        });
