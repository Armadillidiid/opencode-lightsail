import type { Writable } from "node:stream";
import type { AwsIdentity } from "@opencode-bazook/contracts";
import { NodeServices } from "@effect/platform-node";
import { Cause, Effect, Exit, Result } from "effect";
import {
  createClackAuthSpinner,
  showClackAuthenticated,
  showClackLoginWarning,
  type ClackSpinnerHandle,
} from "../auth/terminal-status.ts";
import type { AwsProfilesLoader } from "../aws/auth-plan.ts";
import {
  type AwsAuthError,
  type AwsCallerIdentity,
  type AwsLoginPlan,
} from "../aws/auth-parsing.ts";
import {
  checkAwsCallerIdentity,
  makeAwsIdentity,
  recheckAwsCallerIdentity,
  resolveAwsLoginPlan,
  runAwsLogin,
} from "../aws/auth.ts";
import {
  runAwsCliWithSpawner,
  type AwsCliRunner,
} from "../aws/cli.ts";

export interface CliAuthOptions {
  readonly profile: string | undefined;
  readonly interactive: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly stderr: Writable;
  readonly runAwsCli?: AwsCliRunner;
  readonly loadAwsProfiles?: AwsProfilesLoader;
  readonly authSpinnerFactory?: (output: Writable) => ClackSpinnerHandle;
}

export type CliAuthenticate = (
  options: CliAuthOptions,
) => Effect.Effect<AwsIdentity, AwsAuthError>;

type PreAuthOutcome =
  | { readonly kind: "authenticated"; readonly identity: AwsCallerIdentity }
  | { readonly kind: "login"; readonly plan: AwsLoginPlan };

const withAuthSpinner = <A, E>(
  options: CliAuthOptions,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const spinner = createClackAuthSpinner({
      output: options.stderr,
      interactive: options.interactive,
      spinnerFactory: options.authSpinnerFactory,
    });
    spinner.start();
    return effect.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
            spinner.stop();
          } else {
            spinner.error();
          }
        }),
      ),
    );
  });

/**
 * Authenticate in phases: check the current identity, plan and run AWS login
 * when needed, then re-check once. Interactive TTY status and spinner output
 * stay on the injected stderr stream; the Node child-process adapter is
 * isolated here so the CLI program composes only the Effect boundary.
 */
export const authenticateWithPhases = (
  options: CliAuthOptions,
): Effect.Effect<AwsIdentity, AwsAuthError> =>
  Effect.gen(function* () {
    const runAwsCli: AwsCliRunner =
      options.runAwsCli ??
      ((args, runOptions) =>
        Effect.provide(
          runAwsCliWithSpawner(args, {
            ...runOptions,
            env: options.env,
          }),
          NodeServices.layer,
        ));

    const preLoginResult = yield* Effect.result(
      withAuthSpinner(
        options,
        Effect.gen(function* () {
          const checked = yield* checkAwsCallerIdentity({
            profile: options.profile,
            runAwsCli,
          });
          if (checked !== undefined) {
            return {
              kind: "authenticated",
              identity: checked,
            } satisfies PreAuthOutcome;
          }
          const plan = yield* resolveAwsLoginPlan({
            profile: options.profile,
            interactive: options.interactive,
            env: options.env,
            loadAwsProfiles: options.loadAwsProfiles,
          });
          return { kind: "login", plan } satisfies PreAuthOutcome;
        }),
      ),
    );

    if (Result.isFailure(preLoginResult)) {
      return yield* Effect.fail(preLoginResult.failure);
    }

    const outcome = preLoginResult.success;
    if (outcome.kind === "authenticated") {
      if (options.interactive) {
        yield* Effect.sync(() =>
          showClackAuthenticated(options.stderr, outcome.identity.arn),
        );
      }
      return makeAwsIdentity(options.profile, outcome.identity, options.env);
    }

    if (options.interactive) {
      yield* Effect.sync(() =>
        showClackLoginWarning(options.stderr, options.env),
      );
    }
    yield* runAwsLogin({
      plan: outcome.plan,
      runAwsCli,
      forwardOutputTo: options.stderr,
    });
    const rechecked = yield* withAuthSpinner(
      options,
      recheckAwsCallerIdentity({ plan: outcome.plan, runAwsCli }),
    );
    if (options.interactive) {
      yield* Effect.sync(() =>
        showClackAuthenticated(options.stderr, rechecked.arn),
      );
    }
    return makeAwsIdentity(options.profile, rechecked, options.env);
  });

export const defaultAuthenticate: CliAuthenticate = (options) =>
  authenticateWithPhases(options);
