import { describe, expect, it } from "vitest";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  createAtomHarness,
  deferredResponse,
  descriptorResponse,
  tokenA,
  waitForAtomValue,
  waitForState,
  withAtomHarness,
} from "./connector-test-harness.ts";
import type {
  ConnectorFactoryOptions,
  HarnessOptions,
} from "./connector-test-harness.ts";
import { createDeploymentAtoms } from "./deployment-atoms.ts";
import { createConnectorSession } from "./connector-session.ts";

const createDeploymentHarnessAtoms = (options: ConnectorFactoryOptions) => {
  const session = createConnectorSession({
    sessionStorage: options.sessionStorage,
    fetch: options.fetch,
    timeout: options.timeout,
  });
  const deployments = createDeploymentAtoms(session.runtime, {
    fetch: options.fetch,
    timeout: options.timeout,
  });
  return { ...session, ...deployments };
};
const createHarness = (options: HarnessOptions = {}) =>
  createAtomHarness(options, createDeploymentHarnessAtoms);
type DeploymentHarness = ReturnType<typeof createHarness>;
const withHarness = (
  options: HarnessOptions,
  run: (harness: DeploymentHarness) => Promise<void>,
) => withAtomHarness(options, createDeploymentHarnessAtoms, run);

describe("web connector password reveal atom", () => {
  it("reveals a deployment password and clears the retained result on reset", () =>
    withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: (request) => {
          if (request.method === "POST") {
            return new Response(
              JSON.stringify({ password: "generated-secret" }),
              {
                status: 200,
                headers: {
                  "content-type": "application/json",
                  "cache-control": "no-store",
                },
              },
            );
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry, requests }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        const atom = atoms.revealDeploymentPasswordAtom;
        const result = await waitForAtomValue(
          registry,
          atom,
          AsyncResult.isSuccess,
          () => {
            registry.set(atom, { id: "dep-1" });
          },
          "reveal password atom",
        );
        if (!AsyncResult.isSuccess(result)) {
          throw new Error("Expected a successful reveal result");
        }
        expect(result.value).toEqual({ password: "generated-secret" });
        const revealRequest = requests.find(
          (request) => request.method === "POST",
        );
        expect(revealRequest?.url).toContain(
          "/deployments/dep-1/password/reveal",
        );
        expect(revealRequest?.authorization).toBe("Bearer " + tokenA);

        expect(JSON.stringify(registry.get(atom))).toContain(
          "generated-secret",
        );
        registry.set(atom, Atom.Reset);
        expect(JSON.stringify(registry.get(atom))).not.toContain(
          "generated-secret",
        );
        expect(AsyncResult.isSuccess(registry.get(atom))).toBe(false);
      },
    ));

  it("holds no secret in the atom result while reveal is pending", () => {
    const response = deferredResponse();
    return withHarness(
      {
        stored: { token: tokenA, port: 48456 },
        handler: (request) => {
          if (request.method === "POST") {
            return response.promise;
          }
          return descriptorResponse();
        },
      },
      async ({ atoms, registry }) => {
        await waitForState(
          registry,
          atoms.stateAtom,
          (next) => next.status === "connected",
          () => {
            registry.mount(atoms.initializeAtom);
          },
        );
        const atom = atoms.revealDeploymentPasswordAtom;
        registry.set(atom, { id: "dep-1" });
        const pendingResult = registry.get(atom);
        expect(pendingResult.waiting).toBe(true);
        expect(JSON.stringify(pendingResult)).not.toContain("pending-secret");
        response.resolve(
          new Response(JSON.stringify({ password: "pending-secret" }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          }),
        );
        const result = await waitForAtomValue(
          registry,
          atom,
          AsyncResult.isSuccess,
          () => {},
          "pending reveal completion",
        );
        expect(JSON.stringify(result)).toContain("pending-secret");
        registry.set(atom, Atom.Reset);
        expect(JSON.stringify(registry.get(atom))).not.toContain(
          "pending-secret",
        );
      },
    );
  });
});
