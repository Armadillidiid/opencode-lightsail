import { NodeServices } from "@effect/platform-node";
import { Effect, type PlatformError } from "effect";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const browserCommand = (
  url: string,
): { readonly command: string; readonly args: ReadonlyArray<string> } =>
  process.platform === "darwin"
    ? { command: "open", args: [url] }
    : process.platform === "win32"
      ? { command: "cmd", args: ["/c", "start", "", url] }
      : { command: "xdg-open", args: [url] };

/**
 * Open a URL through the platform child-process service. The child is detached
 * and unreferenced before the scope closes so the browser outlives the CLI.
 */
export const openInBrowser = (
  url: string,
): Effect.Effect<void, PlatformError.PlatformError, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const { command, args } = browserCommand(url);
    const child = yield* ChildProcess.make(command, args, {
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    yield* child.unref;
  }).pipe(Effect.scoped);

/**
 * Node runtime adapter for the CLI browser launch boundary. This is the only
 * place the browser module provides the Node platform services.
 */
export const openUrlInBrowser = (
  url: string,
): Effect.Effect<void, PlatformError.PlatformError> =>
  Effect.provide(openInBrowser(url), NodeServices.layer);
