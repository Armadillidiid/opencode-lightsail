import { Cause, Context, Effect, Exit, Layer, Ref, Result } from "effect";
import {
  DeploymentErrorKind,
  type AwsIdentity,
  type DeploymentCreated,
  type DeploymentError as DeploymentErrorPayload,
  type DeploymentEventLevel,
  type DeploymentOutputs,
  type DeploymentPasswordRevealResponse,
  type DeploymentPhase,
  type DeploymentRequest,
  type DeploymentSnapshot,
  type DeploymentSummary,
} from "@opencode-bazook/contracts";
import { redactLogText } from "../redaction.ts";
import { CdkToolkit, CdkToolkitError } from "./cdk-toolkit.ts";
import {
  DeploymentConflict,
  DeploymentInvalidRequest,
  DeploymentNotFound,
  RevealUnavailable,
} from "./errors.ts";
import { SsmSecrets, type SecretsParameterInput } from "./ssm.ts";
import { sanitizeDeploymentEventMessage } from "./events.ts";
import {
  precheckReveal,
  resolveRevealAfterRead,
  revealUnavailableMessage,
  type RevealResolution,
} from "./password-reveal.ts";
import {
  createDeploymentIdentity,
  type DeploymentIdentity,
} from "./identity.ts";
import {
  validateDeploymentRequest,
  type ValidatedDeploymentInput,
} from "./request.ts";
import {
  appendDeploymentEvent,
  createDeployment,
  deleteDeployment,
  finishDeploymentDeletion,
  finishDeploymentFailure,
  finishDeploymentSuccess,
  initialRegistryState,
  listSummaries,
  revealDeploymentPassword,
  snapshotOf,
  startDeployment,
  updateDeploymentPhase,
  type CreateTransition,
  type DeleteTransition,
  type DeletionOutcome,
  type RegistryState,
  type RevealTransition,
} from "./registry.ts";

const notFound = (id: string): DeploymentNotFound =>
  new DeploymentNotFound({
    message: 'Deployment "' + id + '" was not found',
    deploymentId: id,
  });

export interface DeploymentGetOptions {
  readonly afterSeq?: number;
}

export interface DeploymentServiceService {
  readonly create: (
    request: DeploymentRequest,
    identity: AwsIdentity,
  ) => Effect.Effect<
    DeploymentCreated,
    DeploymentInvalidRequest | DeploymentConflict
  >;
  readonly list: () => Effect.Effect<Array<DeploymentSummary>>;
  readonly get: (
    id: string,
    options?: DeploymentGetOptions,
  ) => Effect.Effect<DeploymentSnapshot, DeploymentNotFound>;
  readonly delete: (
    id: string,
  ) => Effect.Effect<
    DeploymentSnapshot,
    DeploymentNotFound | DeploymentConflict
  >;
  readonly revealPassword: (
    id: string,
  ) => Effect.Effect<
    DeploymentPasswordRevealResponse,
    DeploymentNotFound | RevealUnavailable
  >;
}

export class DeploymentService extends Context.Service<
  DeploymentService,
  DeploymentServiceService
>()("opencode-bazook/server/DeploymentService") {
  static readonly layerOf = (
    service: DeploymentServiceService,
  ): Layer.Layer<DeploymentService> =>
    Layer.succeed(DeploymentService, service);
}

export interface DeploymentServiceOptions {
  readonly now?: () => string;
  readonly makeId?: () => string;
}

const describeFailure = (
  error: unknown,
): { readonly message: string; readonly kind?: DeploymentErrorKind } => {
  if (error instanceof CdkToolkitError) {
    return { message: error.message, kind: error.kind };
  }
  if (error instanceof Error) {
    return { message: error.message };
  }
  return { message: String(error) };
};

const describeDeletionFailure = (error: unknown): DeploymentErrorPayload => {
  const failure = describeFailure(error);
  const message = sanitizeDeploymentEventMessage(failure.message);
  return failure.kind === undefined
    ? { message }
    : { message, kind: failure.kind };
};

export const makeDeploymentServiceLive = (
  options: DeploymentServiceOptions = {},
): Layer.Layer<DeploymentService, never, CdkToolkit | SsmSecrets> => {
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? (() => crypto.randomUUID());

  return Layer.effect(
    DeploymentService,
    Effect.gen(function* () {
      const toolkit = yield* CdkToolkit;
      const ssm = yield* SsmSecrets;
      const scope = yield* Effect.scope;
      const stateRef = yield* Ref.make<RegistryState>(initialRegistryState());

      const updatePhase = (
        id: string,
        phase: DeploymentPhase,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) =>
          updateDeploymentPhase(state, id, phase, now()),
        );

      const addEvent = (
        id: string,
        level: DeploymentEventLevel,
        message: string,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) =>
          appendDeploymentEvent(state, id, level, message, now()),
        );

      const finishSuccess = (
        id: string,
        outputs: DeploymentOutputs,
        reveal: RevealResolution,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) =>
          finishDeploymentSuccess(state, id, {
            outputs,
            reveal,
            finishedAt: now(),
            succeededTimestamp: now(),
            revealTimestamp: now(),
          }),
        );

      const finishFailure = (
        id: string,
        failure: {
          readonly message: string;
          readonly kind?: DeploymentErrorKind;
        },
      ): Effect.Effect<void> => {
        const message = redactLogText(failure.message);
        const error: DeploymentErrorPayload =
          failure.kind === undefined
            ? { message }
            : { message, kind: failure.kind };
        return Ref.update(stateRef, (state) =>
          finishDeploymentFailure(state, id, {
            error,
            finishedAt: now(),
            timestamp: now(),
          }),
        );
      };

      const resolveRevealAfterSuccess = (
        precheck: ReturnType<typeof precheckReveal>,
        secretsInput: SecretsParameterInput,
      ): Effect.Effect<RevealResolution> =>
        Effect.gen(function* () {
          if (precheck.kind === "resolved") {
            return precheck.resolution;
          }
          const result = yield* ssm.getSecretsParameter({
            ...secretsInput,
            withDecryption: true,
          });
          return resolveRevealAfterRead(result);
        });

      const runDeployment = (
        deploymentIdentity: DeploymentIdentity,
        validated: ValidatedDeploymentInput,
      ): Effect.Effect<void> => {
        const id = deploymentIdentity.id;
        return Effect.gen(function* () {
          yield* Ref.update(stateRef, (state) =>
            startDeployment(state, id, now(), now()),
          );

          const secretsInput: SecretsParameterInput = {
            region: validated.region,
            profile: validated.profile,
            name: validated.config.secretsParameterName,
          };
          const precheckResult = yield* ssm.getSecretsParameter({
            ...secretsInput,
            withDecryption: false,
          });
          const precheck = precheckReveal(precheckResult);

          const exit = yield* Effect.exit(
            toolkit.deploy({
              identity: deploymentIdentity,
              account: validated.account,
              region: validated.region,
              profile: validated.profile,
              config: validated.config,
              context: validated.context,
              onPhase: (phase) => updatePhase(id, phase),
              onEvent: (level, message) => addEvent(id, level, message),
            }),
          );

          if (Exit.isSuccess(exit)) {
            const reveal = yield* resolveRevealAfterSuccess(
              precheck,
              secretsInput,
            );
            yield* finishSuccess(id, exit.value, reveal);
            return;
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return;
          }
          yield* finishFailure(id, describeFailure(Cause.squash(exit.cause)));
        });
      };

      const finishDeletion = (
        id: string,
        outcome: DeletionOutcome,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) =>
          finishDeploymentDeletion(state, id, {
            outcome,
            finishedAt: now(),
            timestamp: now(),
          }),
        );

      const runDeletion = (
        id: string,
        deploymentIdentity: DeploymentIdentity,
        target: { readonly region: string; readonly profile: string | null },
      ): Effect.Effect<void> => {
        const exit = Effect.exit(
          toolkit.delete({
            identity: deploymentIdentity,
            region: target.region,
            profile: target.profile,
          }),
        );
        return exit.pipe(
          Effect.flatMap((result) => {
            if (Exit.isSuccess(result)) {
              return finishDeletion(id, { ok: true });
            }
            if (Cause.hasInterruptsOnly(result.cause)) {
              return Effect.void;
            }
            return finishDeletion(id, {
              ok: false,
              error: describeDeletionFailure(Cause.squash(result.cause)),
            });
          }),
        );
      };

      const create = Effect.fn("DeploymentService.create")(function* (
        request: DeploymentRequest,
        awsIdentity: AwsIdentity,
      ) {
        const deploymentIdentity = createDeploymentIdentity(makeId());
        const validation = validateDeploymentRequest(
          request,
          awsIdentity,
          deploymentIdentity,
        );
        if (Result.isFailure(validation)) {
          return yield* Effect.fail(
            new DeploymentInvalidRequest({
              message: validation.failure,
            }),
          );
        }
        const validated = validation.success;
        const createdAt = now();
        const queuedTimestamp = now();

        const transition = yield* Ref.modify(
          stateRef,
          (state): readonly [CreateTransition, RegistryState] => {
            const result = createDeployment(state, {
              identity: deploymentIdentity,
              target: {
                region: validated.region,
                profile: validated.profile,
              },
              createdAt,
              queuedTimestamp,
            });
            return [result, result.state];
          },
        );
        if (transition.outcome === "conflict") {
          return yield* Effect.fail(
            new DeploymentConflict({
              message: transition.decision.message,
              kind: transition.decision.conflictKind,
            }),
          );
        }

        yield* Effect.forkIn(
          runDeployment(deploymentIdentity, validated),
          scope,
        );
        return { id: transition.record.identity.id };
      });

      const list = Effect.fn("DeploymentService.list")(function* () {
        const state = yield* Ref.get(stateRef);
        return listSummaries(state);
      });

      const get = Effect.fn("DeploymentService.get")(function* (
        id: string,
        options: DeploymentGetOptions = {},
      ) {
        const afterSeq = options.afterSeq;
        const state = yield* Ref.get(stateRef);
        const record = state.records.get(id);
        if (record === undefined) {
          return yield* Effect.fail(notFound(id));
        }
        return snapshotOf(record, afterSeq ?? 0);
      });

      const deleteDeploymentOperation = Effect.fn("DeploymentService.delete")(
        function* (id: string) {
          const transition = yield* Ref.modify(
            stateRef,
            (state): readonly [DeleteTransition, RegistryState] => {
              const result = deleteDeployment(state, id, {
                startedAt: now(),
                timestamp: now(),
              });
              return [result, result.state];
            },
          );
          switch (transition.outcome) {
            case "missing":
              return yield* Effect.fail(notFound(id));
            case "conflict":
              return yield* Effect.fail(
                new DeploymentConflict({
                  message: transition.decision.message,
                  kind: transition.decision.conflictKind,
                }),
              );
            case "started": {
              const snapshot = snapshotOf(transition.record);
              yield* Effect.forkIn(
                runDeletion(id, transition.identity, transition.target),
                scope,
              );
              return snapshot;
            }
          }
        },
      );

      const revealPassword = Effect.fn("DeploymentService.revealPassword")(
        function* (id: string) {
          const transition = yield* Ref.modify(
            stateRef,
            (state): readonly [RevealTransition, RegistryState] => {
              const result = revealDeploymentPassword(state, id);
              return [result, result.state];
            },
          );
          switch (transition.outcome.kind) {
            case "missing":
              return yield* Effect.fail(notFound(id));
            case "revealed":
              return { password: transition.outcome.password };
            case "unavailable":
              return yield* Effect.fail(
                new RevealUnavailable({
                  message: revealUnavailableMessage(transition.outcome.reason),
                  reason: transition.outcome.reason,
                }),
              );
          }
        },
      );

      return {
        create,
        delete: deleteDeploymentOperation,
        get,
        list,
        revealPassword,
      };
    }),
  );
};

export const DeploymentServiceLive: Layer.Layer<
  DeploymentService,
  never,
  CdkToolkit | SsmSecrets
> = makeDeploymentServiceLive();
