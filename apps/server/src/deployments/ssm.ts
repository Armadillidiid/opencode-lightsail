import { Context, Effect, Layer, Result } from "effect";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import {
  createCredentialsProvider,
  errorHttpStatus,
  errorName,
  type AwsClientConfig,
} from "../aws/client.ts";

export type SecretsParameterReadResult =
  | { readonly status: "found"; readonly value: string }
  | { readonly status: "not_found" }
  | { readonly status: "permission_denied" }
  | { readonly status: "unavailable" };

export interface SecretsParameterInput {
  readonly region: string;
  readonly profile: string | null;
  readonly name: string;
}

export interface SsmSecretsAdapter {
  /**
   * Read a Secrets parameter. Existence checks use withDecryption=false;
   * only the post-success password read uses withDecryption=true.
   */
  readonly getSecretsParameter: (
    input: SecretsParameterInput & { readonly withDecryption: boolean },
  ) => Effect.Effect<SecretsParameterReadResult>;
  /** Disposes any cached clients; provided by the production layer. */
  readonly dispose?: () => Effect.Effect<void>;
}

export class SsmSecrets extends Context.Service<
  SsmSecrets,
  SsmSecretsAdapter
>()("opencode-bazook/server/SsmSecrets") {}

export interface SecretsParameterResponseLike {
  readonly Parameter?:
    | {
        readonly Value?: string | undefined;
      }
    | undefined;
}

export interface SsmClientLike {
  send(command: GetParameterCommand): Promise<SecretsParameterResponseLike>;
  destroy?(): void;
}

export interface SsmSecretsAdapterDeps {
  readonly createClient?: (config: AwsClientConfig) => SsmClientLike;
}

export const createDefaultSsmClient = ({
  region,
  profile,
}: AwsClientConfig): SsmClientLike => {
  const client = new SSMClient({
    region,
    credentials: createCredentialsProvider(profile),
  });
  return {
    send: (command) => client.send(command),
    destroy: () => client.destroy(),
  };
};

const PermissionFailureNames = new Set([
  "AccessDeniedException",
  "AccessDenied",
  "UnauthorizedOperation",
  "KMSAccessDeniedException",
  "KMS.NotFoundException",
  "KMS.DisabledException",
  "KMS.InvalidKeyUsageException",
  "KMSInvalidStateException",
  "IncorrectKeyException",
]);

const isParameterNotFound = (error: unknown): boolean =>
  errorName(error) === "ParameterNotFound";

const isPermissionDenied = (error: unknown): boolean =>
  PermissionFailureNames.has(errorName(error)) ||
  errorHttpStatus(error) === 403;

const classifyError = (error: unknown): SecretsParameterReadResult => {
  if (isParameterNotFound(error)) {
    return { status: "not_found" };
  }
  if (isPermissionDenied(error)) {
    return { status: "permission_denied" };
  }
  return { status: "unavailable" };
};

export const createSsmSecretsAdapter = (
  deps: SsmSecretsAdapterDeps = {},
): SsmSecretsAdapter => {
  const createClient = deps.createClient ?? createDefaultSsmClient;
  const clients = new Map<string, SsmClientLike>();
  const clientKey = (input: AwsClientConfig): string =>
    input.region + "\u0000" + (input.profile ?? "");
  const clientFor = (config: AwsClientConfig): SsmClientLike => {
    const key = clientKey(config);
    const existing = clients.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const client = createClient(config);
    clients.set(key, client);
    return client;
  };
  const dispose = (): Effect.Effect<void> =>
    Effect.sync(() => {
      for (const client of clients.values()) {
        client.destroy?.();
      }
      clients.clear();
    });

  return {
    getSecretsParameter: Effect.fn("SsmSecrets.getSecretsParameter")((input) =>
      Effect.gen(function* () {
        const client = clientFor({
          region: input.region,
          profile: input.profile,
        });
        const outcome = yield* Effect.result(
          Effect.tryPromise({
            try: () =>
              client.send(
                new GetParameterCommand({
                  Name: input.name,
                  WithDecryption: input.withDecryption,
                }),
              ),
            catch: (error) => error,
          }),
        );
        if (Result.isFailure(outcome)) {
          return classifyError(outcome.failure);
        }
        const value = outcome.success.Parameter?.Value;
        if (value === undefined) {
          return { status: "unavailable" };
        }
        return { status: "found", value };
      }),
    ),
    dispose,
  };
};

export const SsmSecretsLive: Layer.Layer<SsmSecrets> = Layer.effect(
  SsmSecrets,
  Effect.acquireRelease(
    Effect.sync(() => createSsmSecretsAdapter()),
    (adapter) => adapter.dispose?.() ?? Effect.void,
  ),
);

const passwordLinePrefix = "OPENCODE_PASSWORD=";

/**
 * Parse only the OPENCODE_PASSWORD= line from the Secrets parameter value,
 * matching read_opencode_password in opencode-common.sh (first matching line,
 * CR stripped). Returns undefined when the line is absent or empty.
 */
export const parseOpenCodePassword = (value: string): string | undefined => {
  const line = value
    .split("\n")
    .find((entry) => entry.startsWith(passwordLinePrefix));
  if (line === undefined) {
    return undefined;
  }
  const password = line.slice(passwordLinePrefix.length).replaceAll("\r", "");
  return password.length === 0 ? undefined : password;
};
