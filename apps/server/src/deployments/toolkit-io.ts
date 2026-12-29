import { Effect } from "effect";
import {
  BaseCredentials,
  type IIoHost,
  type IoMessage,
  type IoRequest,
  type ToolkitOptions,
} from "@aws-cdk/toolkit-lib";
import type { DeploymentEventLevel } from "@opencode-bazook/contracts";

export type DeploymentEventReporter = (
  level: DeploymentEventLevel,
  message: string,
) => Effect.Effect<void>;

export const createToolkitOptions = (options: {
  readonly profile: string | null;
  readonly ioHost: IIoHost;
  readonly baseCredentials?: Pick<typeof BaseCredentials, "awsCliCompatible">;
}): ToolkitOptions => {
  const baseCredentials = options.baseCredentials ?? BaseCredentials;
  return {
    ioHost: options.ioHost,
    color: false,
    emojis: false,
    sdkConfig: {
      baseCredentials:
        options.profile === null
          ? baseCredentials.awsCliCompatible()
          : baseCredentials.awsCliCompatible({ profile: options.profile }),
    },
  };
};

export const mapIoLevel = (
  level: IoMessage<unknown>["level"],
): DeploymentEventLevel => {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  return "info";
};

/**
 * IoHost adapter that bridges Toolkit notifications and requests into
 * Deployment events without prompting. Requests are answered with their
 * default response (auto-approval for deploy confirmation).
 *
 * The Toolkit IIoHost interface is Promise/callback based while Deployment
 * events are Effects, so Effect.runPromise is the single bridge between those
 * models. It stays isolated here so the synchronous Toolkit boundary does not
 * leak into deployment orchestration.
 */
export const createToolkitIoHost = (
  onEvent: DeploymentEventReporter,
): IIoHost => {
  const emit = (level: IoMessage<unknown>["level"], message: string) =>
    message.length === 0
      ? Promise.resolve()
      : Effect.runPromise(onEvent(mapIoLevel(level), message));

  return {
    notify: async (message) => {
      await emit(message.level, message.message);
    },
    requestResponse: async <T>(message: IoRequest<unknown, T>): Promise<T> => {
      await emit(message.level, message.message);
      return message.defaultResponse;
    },
  };
};
