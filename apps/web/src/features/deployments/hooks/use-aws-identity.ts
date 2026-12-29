import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { AwsIdentity } from "@opencode-bazook/contracts";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import { connectorAwsIdentityAtom } from "#/lib/connector.ts";
import { describeDeploymentError } from "../deployment-form.ts";

export type AwsIdentityLoadState =
  | { readonly status: "loading" }
  | { readonly status: "success"; readonly identity: AwsIdentity }
  | { readonly status: "failure"; readonly message: string };

export function useAwsIdentity() {
  const result = useAtomValue(connectorAwsIdentityAtom);
  const retry = useAtomRefresh(connectorAwsIdentityAtom);
  const state: AwsIdentityLoadState = AsyncResult.isSuccess(result)
    ? { status: "success", identity: result.value }
    : AsyncResult.isFailure(result)
      ? {
          status: "failure",
          message: describeDeploymentError(Cause.squash(result.cause)),
        }
      : { status: "loading" };
  return { state, retry };
}
