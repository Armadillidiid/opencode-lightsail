import { assert, describe, it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, PubSub, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorUnauthorized,
  DeploymentCreated,
  DeploymentPasswordRevealResponse,
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { ConnectorToken } from "../src/auth/token.ts";
import { AwsIdentity as AwsIdentityService } from "../src/aws/identity.ts";
import {
  CdkToolkit,
  CdkToolkitError,
  type CdkToolkitDeploymentInput,
} from "../src/deployments/cdk-toolkit.ts";
import {
  DeploymentService,
  makeDeploymentServiceLive,
  type DeploymentServiceOptions,
  type DeploymentServiceService,
} from "../src/deployments/service.ts";
import { SsmSecrets, type SsmSecretsAdapter } from "../src/deployments/ssm.ts";
import { ApiLive } from "../src/server.ts";
import {
  completeCdkToolkitAdapter,
  existingSecrets,
  identity,
  outputs,
  testSecretsParameterName,
  testStackId,
  type TestCdkToolkitAdapter,
} from "./helpers/deployment.ts";

const testToken = "test-connector-token";
const baseUrl = "http://127.0.0.1:48456";

type Handler = (request: Request) => Promise<Response>;

type Snapshot = Schema.Schema.Type<typeof DeploymentSnapshot>;

const makeServiceLayer = (
  adapter: TestCdkToolkitAdapter,
  ssm: SsmSecretsAdapter = existingSecrets,
  options: DeploymentServiceOptions = {},
) =>
  makeDeploymentServiceLive(options).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(CdkToolkit, completeCdkToolkitAdapter(adapter)),
        Layer.succeed(SsmSecrets, ssm),
      ),
    ),
  );

const makeRawLayer = (service: DeploymentServiceService) =>
  ApiLive.pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(
        AwsIdentityService.layerOf(identity),
        DeploymentService.layerOf(service),
      ),
    ),
    Layer.provide(ConnectorToken.layerOf(testToken)),
    Layer.provide(HttpServer.layerServices),
  );

const withHttp = <A, E>(
  adapter: TestCdkToolkitAdapter,
  f: (
    handler: Handler,
    waitForSnapshot: (
      id: string,
      predicate: (snapshot: Snapshot) => boolean,
    ) => Effect.Effect<Snapshot>,
    waitForTerminal: (id: string) => Effect.Effect<Snapshot>,
  ) => Effect.Effect<A, E>,
  ssm: SsmSecretsAdapter = existingSecrets,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.unbounded<string>();
      const subscription = yield* PubSub.subscribe(changes);
      const context = yield* Layer.build(
        makeServiceLayer(adapter, ssm, {
          onChange: (snapshot) => PubSub.publish(changes, snapshot.id),
        }),
      );
      const service = Context.get(context, DeploymentService);
      return yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(makeRawLayer(service), {
            disableLogger: true,
          }),
        ),
        ({ handler }) => {
          const waitForSnapshot = (
            id: string,
            predicate: (snapshot: Snapshot) => boolean,
          ) => waitForHttpSnapshot(handler, subscription, id, predicate);
          const waitForTerminal = (id: string) =>
            waitForSnapshot(
              id,
              (snapshot) =>
                snapshot.status === "succeeded" || snapshot.status === "failed",
            );
          return f(handler, waitForSnapshot, waitForTerminal);
        },
        ({ dispose }) => Effect.promise(dispose),
      );
    }),
  );

const sendJson = (
  handler: Handler,
  path: string,
  options: {
    readonly method?: string;
    readonly body?: unknown;
    readonly token?: string | null;
  } = {},
): Effect.Effect<Response> =>
  Effect.tryPromise(() => {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.token !== null) {
      headers.authorization = "Bearer " + (options.token ?? testToken);
    }
    return handler(
      new Request(baseUrl + path, {
        method: options.method ?? "GET",
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
    );
  }).pipe(Effect.orDie);

const readJson = (response: Response): Effect.Effect<unknown> =>
  Effect.gen(function* () {
    const body: unknown = yield* Effect.tryPromise(() => response.json()).pipe(
      Effect.orDie,
    );
    return body;
  });

const readSnapshot = (
  response: Response,
): Effect.Effect<Schema.Schema.Type<typeof DeploymentSnapshot>> =>
  Effect.gen(function* () {
    const body = yield* readJson(response);
    return Schema.decodeUnknownSync(DeploymentSnapshot)(body);
  });

const readSummaries = (
  response: Response,
): Effect.Effect<ReadonlyArray<Schema.Schema.Type<typeof DeploymentSummary>>> =>
  Effect.gen(function* () {
    const body = yield* readJson(response);
    return Schema.decodeUnknownSync(Schema.Array(DeploymentSummary))(body);
  });

const waitForHttpSnapshot = (
  handler: Handler,
  changes: PubSub.Subscription<string>,
  id: string,
  predicate: (snapshot: Snapshot) => boolean,
) =>
  Effect.gen(function* () {
    while (true) {
      const response = yield* sendJson(handler, "/deployments/" + id);
      assert.strictEqual(response.status, 200);
      const snapshot = yield* readSnapshot(response);
      if (predicate(snapshot)) {
        return snapshot;
      }
      yield* PubSub.take(changes);
    }
  });

describe("deployment HTTP API", () => {
  it.live("enforces bearer auth while keeping health public", () =>
    withHttp(
      { deploy: () => Effect.die(new Error("must not run")) },
      (handler) =>
        Effect.gen(function* () {
          const unauthCreate = yield* sendJson(handler, "/deployments", {
            method: "POST",
            body: {},
            token: null,
          });
          assert.strictEqual(unauthCreate.status, 401);
          const unauthCreateBody = yield* readJson(unauthCreate);
          const unauthCreateError = Schema.decodeUnknownSync(
            ConnectorUnauthorized,
          )(unauthCreateBody);
          assert.strictEqual(unauthCreateError._tag, "ConnectorUnauthorized");

          const unauthGet = yield* sendJson(handler, "/deployments/missing", {
            token: null,
          });
          assert.strictEqual(unauthGet.status, 401);

          const unauthList = yield* sendJson(handler, "/deployments", {
            token: null,
          });
          assert.strictEqual(unauthList.status, 401);

          const unauthDelete = yield* sendJson(
            handler,
            "/deployments/missing",
            {
              method: "DELETE",
              token: null,
            },
          );
          assert.strictEqual(unauthDelete.status, 401);

          const health = yield* sendJson(handler, "/health", { token: null });
          assert.strictEqual(health.status, 200);
          const healthBody = yield* readJson(health);
          assert.deepStrictEqual(healthBody, { status: "ok" });
        }),
    ),
  );

  it.live(
    "accepts a deployment, rejects concurrent creates, and exposes the lifecycle",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        yield* withHttp(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                yield* input.onPhase("synthesizing");
                yield* input.onEvent("info", "synth complete");
                yield* Deferred.await(gate);
                yield* input.onPhase("deploying");
                yield* input.onPhase("finalizing");
                return outputs;
              }),
          },
          (handler, waitForSnapshot, waitForTerminal) =>
            Effect.gen(function* () {
              const createdResponse = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {},
              });
              assert.strictEqual(createdResponse.status, 202);
              const createdBody = yield* readJson(createdResponse);
              const created =
                Schema.decodeUnknownSync(DeploymentCreated)(createdBody);
              assert.isString(created.id);

              const conflictResponse = yield* sendJson(
                handler,
                "/deployments",
                {
                  method: "POST",
                  body: {},
                },
              );
              assert.strictEqual(conflictResponse.status, 409);
              const conflictBody = yield* readJson(conflictResponse);
              const conflict =
                Schema.decodeUnknownSync(ConnectorConflict)(conflictBody);
              assert.strictEqual(conflict._tag, "ConnectorConflict");

              const running = yield* sendJson(
                handler,
                "/deployments/" + created.id,
              );
              assert.strictEqual(running.status, 200);
              const runningBody = yield* readSnapshot(running);
              assert.strictEqual(runningBody.id, created.id);
              assert.match(
                created.id,
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
              );
              assert.strictEqual(runningBody.stackId, testStackId(created.id));
              assert.include(["queued", "running"], runningBody.status);

              yield* Deferred.succeed(gate, undefined);
              const final = yield* waitForTerminal(created.id);
              assert.strictEqual(final.status, "succeeded");
              assert.strictEqual(final.phase, "finalizing");
              assert.deepStrictEqual(final.outputs, outputs);
              const events = final.events;
              assert.isAtLeast(events.length, 3);
              let expectedSeq = 1;
              for (const event of events) {
                assert.strictEqual(event.seq, expectedSeq);
                expectedSeq += 1;
              }
              assert.strictEqual(final.lastSeq, events.length);
              assert.strictEqual(final.truncated, false);

              const missing = yield* sendJson(
                handler,
                "/deployments/unknown-id",
              );
              assert.strictEqual(missing.status, 404);
              const missingBody = yield* readJson(missing);
              const missingError =
                Schema.decodeUnknownSync(ConnectorNotFound)(missingBody);
              assert.strictEqual(missingError._tag, "ConnectorNotFound");
            }),
        );
      }),
  );

  it.live(
    "returns typed 400 errors for invalid, unknown, secret-like, or cross-field invalid requests",
    () =>
      withHttp(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("synthesizing");
              return outputs;
            }),
        },
        (handler, waitForSnapshot, waitForTerminal) =>
          Effect.gen(function* () {
            const bodies: ReadonlyArray<unknown> = [
              { secretAccessKey: "secret" },
              { tailscaleAuthKey: "tskey-secret" },
              { OPENCODE_PASSWORD: "password" },
              { stackId: "OtherStack" },
              { stackId: "OpenCodeBazook" },
              { exposure: "invalid" },
              { backupRetentionDays: 0 },
              { dnsMode: "route53" },
              { exposure: "tailscale" },
            ];
            for (const body of bodies) {
              const response = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body,
              });
              assert.strictEqual(response.status, 400, JSON.stringify(body));
              const errorBody = yield* readJson(response);
              const error = Schema.decodeUnknownSync(ConnectorInvalidRequest)(
                errorBody,
              );
              assert.strictEqual(error._tag, "ConnectorInvalidRequest");
              assert.isString(error.message);
            }

            const valid = yield* sendJson(handler, "/deployments", {
              method: "POST",
              body: {},
            });
            assert.strictEqual(valid.status, 202);
            const validBody = yield* readJson(valid);
            const created =
              Schema.decodeUnknownSync(DeploymentCreated)(validBody);
            const final = yield* waitForTerminal(created.id);
            assert.strictEqual(final.status, "succeeded");
          }),
      ),
  );

  it.live("exposes failed snapshots with error details", () =>
    withHttp(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("synthesizing");
            yield* input.onPhase("deploying");
            return yield* Effect.fail(
              new CdkToolkitError({
                kind: "deploy",
                message: "Deployment failed: stack rollback",
              }),
            );
          }),
      },
      (handler, waitForSnapshot, waitForTerminal) =>
        Effect.gen(function* () {
          const response = yield* sendJson(handler, "/deployments", {
            method: "POST",
            body: {},
          });
          assert.strictEqual(response.status, 202);
          const body = yield* readJson(response);
          const created = Schema.decodeUnknownSync(DeploymentCreated)(body);
          const final = yield* waitForTerminal(created.id);
          assert.strictEqual(final.status, "failed");
          assert.strictEqual(final.phase, "deploying");
          assert.deepStrictEqual(final.error, {
            message: "Deployment failed: stack rollback",
            kind: "deploy",
          });
          assert.isUndefined(final.outputs);
        }),
    ),
  );

  it.live(
    "propagates profile, account, region, and request context into the adapter",
    () =>
      Effect.gen(function* () {
        let captured: CdkToolkitDeploymentInput | undefined;
        yield* withHttp(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                captured = input;
                yield* input.onPhase("synthesizing");
                return outputs;
              }),
          },
          (handler, waitForSnapshot, waitForTerminal) =>
            Effect.gen(function* () {
              const response = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {
                  region: "us-east-1",
                  instanceName: "bazook",
                  hostname: "oc.example.com",
                },
              });
              assert.strictEqual(response.status, 202);
              const body = yield* readJson(response);
              const created = Schema.decodeUnknownSync(DeploymentCreated)(body);
              const final = yield* waitForTerminal(created.id);
              assert.strictEqual(final.status, "succeeded");
            }),
        );
        if (captured === undefined) {
          throw new Error("missing captured deployment input");
        }
        const deploymentId = captured.config.deploymentId;
        assert.match(
          deploymentId,
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        assert.strictEqual(captured.identity.id, deploymentId);
        assert.strictEqual(
          captured.identity.stackId,
          testStackId(deploymentId),
        );
        assert.strictEqual(captured.account, "123456789012");
        assert.strictEqual(captured.profile, "dev");
        assert.strictEqual(captured.region, "us-east-1");
        assert.strictEqual(captured.config.instanceName, "bazook");
        assert.strictEqual(captured.config.region, "us-east-1");
        assert.strictEqual(
          captured.config.secretsParameterName,
          testSecretsParameterName(deploymentId),
        );
        assert.deepStrictEqual(captured.context, {
          deploymentId,
          instanceName: "bazook",
          hostname: "oc.example.com",
        });
      }),
  );

  it.live(
    "polls events incrementally with afterSeq and rejects invalid cursors",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        yield* withHttp(
          {
            deploy: (input) =>
              Effect.gen(function* () {
                yield* input.onPhase("synthesizing");
                yield* input.onEvent("info", "first event");
                yield* Deferred.await(gate);
                yield* input.onEvent("info", "second event");
                yield* input.onPhase("finalizing");
                return outputs;
              }),
          },
          (handler, waitForSnapshot, waitForTerminal) =>
            Effect.gen(function* () {
              const createdResponse = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {},
              });
              assert.strictEqual(createdResponse.status, 202);
              const created = Schema.decodeUnknownSync(DeploymentCreated)(
                yield* readJson(createdResponse),
              );

              const running = yield* waitForSnapshot(created.id, (snapshot) =>
                snapshot.events.some(
                  (event) => event.message === "first event",
                ),
              );
              const firstEvent = running.events.find(
                (event) => event.message === "first event",
              )!;
              const atCursor = yield* sendJson(
                handler,
                "/deployments/" +
                  created.id +
                  "?afterSeq=" +
                  String(firstEvent.seq),
              );
              assert.strictEqual(atCursor.status, 200);
              const cursorSnapshot = yield* readSnapshot(atCursor);
              assert.ok(
                cursorSnapshot.events.every(
                  (event) => event.seq > firstEvent.seq,
                ),
              );
              assert.ok(
                cursorSnapshot.events.every(
                  (event) => event.message !== "first event",
                ),
              );
              assert.strictEqual(cursorSnapshot.lastSeq, running.lastSeq);
              assert.strictEqual(cursorSnapshot.truncated, running.truncated);

              yield* Deferred.succeed(gate, undefined);
              const final = yield* waitForTerminal(created.id);
              assert.strictEqual(final.status, "succeeded");
              const afterCursor = yield* sendJson(
                handler,
                "/deployments/" +
                  created.id +
                  "?afterSeq=" +
                  String(firstEvent.seq),
              );
              assert.strictEqual(afterCursor.status, 200);
              const afterSnapshot = yield* readSnapshot(afterCursor);
              assert.ok(
                afterSnapshot.events.every(
                  (event) => event.seq > firstEvent.seq,
                ),
              );
              assert.ok(
                afterSnapshot.events.some(
                  (event) => event.message === "second event",
                ),
              );
              assert.ok(
                afterSnapshot.events.every(
                  (event) => event.message !== "first event",
                ),
              );
              assert.strictEqual(afterSnapshot.lastSeq, final.lastSeq);

              const repeated = yield* sendJson(
                handler,
                "/deployments/" +
                  created.id +
                  "?afterSeq=" +
                  String(final.lastSeq),
              );
              assert.strictEqual(repeated.status, 200);
              const repeatedSnapshot = yield* readSnapshot(repeated);
              assert.deepStrictEqual(repeatedSnapshot.events, []);
              assert.strictEqual(repeatedSnapshot.lastSeq, final.lastSeq);
              assert.strictEqual(repeatedSnapshot.status, "succeeded");

              const all = yield* sendJson(
                handler,
                "/deployments/" + created.id + "?afterSeq=0",
              );
              assert.strictEqual(all.status, 200);
              const allSnapshot = yield* readSnapshot(all);
              assert.deepStrictEqual(
                allSnapshot.events.map((event) => event.seq),
                final.events.map((event) => event.seq),
              );

              for (const cursor of ["-1", "abc", "1.5", ""]) {
                const invalid = yield* sendJson(
                  handler,
                  "/deployments/" +
                    created.id +
                    "?afterSeq=" +
                    encodeURIComponent(cursor),
                );
                assert.strictEqual(invalid.status, 400, cursor);
                const invalidError = Schema.decodeUnknownSync(
                  ConnectorInvalidRequest,
                )(yield* readJson(invalid));
                assert.strictEqual(
                  invalidError._tag,
                  "ConnectorInvalidRequest",
                );
              }
            }),
        );
      }),
  );

  it.live(
    "lists recent deployment summaries newest first without outputs or events",
    () =>
      withHttp(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onEvent("info", "worked");
              return outputs;
            }),
        },
        (handler, waitForSnapshot, waitForTerminal) =>
          Effect.gen(function* () {
            const ids: Array<string> = [];
            for (let index = 0; index < 2; index += 1) {
              const response = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {},
              });
              assert.strictEqual(response.status, 202);
              const created = Schema.decodeUnknownSync(DeploymentCreated)(
                yield* readJson(response),
              );
              ids.push(created.id);
              yield* waitForTerminal(created.id);
            }

            const response = yield* sendJson(handler, "/deployments");
            assert.strictEqual(response.status, 200);
            const summaries = yield* readSummaries(response);
            assert.deepStrictEqual(
              summaries.map((summary) => summary.id),
              [ids[1], ids[0]],
            );
            for (const summary of summaries) {
              assert.strictEqual(summary.status, "succeeded");
              assert.strictEqual(summary.stackId, testStackId(summary.id));
              assert.isUndefined(Reflect.get(summary, "events"));
              assert.isUndefined(Reflect.get(summary, "outputs"));
              assert.isUndefined(Reflect.get(summary, "error"));
            }
          }),
      ),
  );

  it.live(
    "reveals a newly generated password once over HTTP with no-store headers",
    () => {
      const secret = "http-revealed-password-secret";
      const ssm: SsmSecretsAdapter = {
        getSecretsParameter: (input) =>
          Effect.succeed(
            input.withDecryption
              ? {
                  status: "found",
                  value:
                    "PROVIDER_KEY=provider\nOPENCODE_PASSWORD=" + secret + "\n",
                }
              : { status: "not_found" },
          ),
      };
      return withHttp(
        {
          deploy: (input) =>
            Effect.gen(function* () {
              yield* input.onPhase("deploying");
              return outputs;
            }),
        },
        (handler, waitForSnapshot, waitForTerminal) =>
          Effect.gen(function* () {
            const unauth = yield* sendJson(
              handler,
              "/deployments/missing/password/reveal",
              { method: "POST", token: null },
            );
            assert.strictEqual(unauth.status, 401);

            const createdResponse = yield* sendJson(handler, "/deployments", {
              method: "POST",
              body: {},
            });
            assert.strictEqual(createdResponse.status, 202);
            const created = Schema.decodeUnknownSync(DeploymentCreated)(
              yield* readJson(createdResponse),
            );
            const final = yield* waitForTerminal(created.id);
            assert.strictEqual(final.status, "succeeded");
            assert.deepStrictEqual(final.passwordReveal, { available: true });
            assert.notInclude(JSON.stringify(final), secret);

            const revealPath =
              "/deployments/" + created.id + "/password/reveal";
            const revealedResponse = yield* sendJson(handler, revealPath, {
              method: "POST",
            });
            assert.strictEqual(revealedResponse.status, 200);
            assert.strictEqual(
              revealedResponse.headers.get("cache-control"),
              "no-store",
            );
            const revealed = Schema.decodeUnknownSync(
              DeploymentPasswordRevealResponse,
            )(yield* readJson(revealedResponse));
            assert.strictEqual(revealed.password, secret);

            const second = yield* sendJson(handler, revealPath, {
              method: "POST",
            });
            assert.strictEqual(second.status, 409);
            const unavailable = Schema.decodeUnknownSync(
              ConnectorPasswordRevealUnavailable,
            )(yield* readJson(second));
            assert.strictEqual(unavailable.reason, "already_revealed");
            assert.notInclude(unavailable.message, secret);

            const after = yield* sendJson(
              handler,
              "/deployments/" + created.id,
            );
            assert.strictEqual(after.status, 200);
            const snapshot = yield* readSnapshot(after);
            assert.deepStrictEqual(snapshot.passwordReveal, {
              available: false,
              reason: "already_revealed",
            });
            assert.notInclude(JSON.stringify(snapshot), secret);

            const missing = yield* sendJson(
              handler,
              "/deployments/unknown-id/password/reveal",
              { method: "POST" },
            );
            assert.strictEqual(missing.status, 404);
            const missingError = Schema.decodeUnknownSync(ConnectorNotFound)(
              yield* readJson(missing),
            );
            assert.strictEqual(missingError.kind, "deployment");
          }),
        ssm,
      );
    },
  );

  it.live("does not reveal an existing Secrets parameter over HTTP", () =>
    withHttp(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onPhase("deploying");
            return outputs;
          }),
      },
      (handler, waitForSnapshot, waitForTerminal) =>
        Effect.gen(function* () {
          const createdResponse = yield* sendJson(handler, "/deployments", {
            method: "POST",
            body: {},
          });
          const created = Schema.decodeUnknownSync(DeploymentCreated)(
            yield* readJson(createdResponse),
          );
          const final = yield* waitForTerminal(created.id);
          assert.deepStrictEqual(final.passwordReveal, {
            available: false,
            reason: "existing_parameter",
          });
          const reveal = yield* sendJson(
            handler,
            "/deployments/" + created.id + "/password/reveal",
            { method: "POST" },
          );
          assert.strictEqual(reveal.status, 409);
          const unavailable = Schema.decodeUnknownSync(
            ConnectorPasswordRevealUnavailable,
          )(yield* readJson(reveal));
          assert.strictEqual(unavailable.reason, "existing_parameter");
        }),
    ),
  );

  it.live("returns truncated and redacted events over HTTP", () =>
    withHttp(
      {
        deploy: (input) =>
          Effect.gen(function* () {
            yield* input.onEvent(
              "info",
              "Authorization: Bearer http-secret-token",
            );
            yield* input.onEvent("info", "y".repeat(5000));
            return outputs;
          }),
      },
      (handler, waitForSnapshot, waitForTerminal) =>
        Effect.gen(function* () {
          const response = yield* sendJson(handler, "/deployments", {
            method: "POST",
            body: {},
          });
          assert.strictEqual(response.status, 202);
          const created = Schema.decodeUnknownSync(DeploymentCreated)(
            yield* readJson(response),
          );
          const final = yield* waitForTerminal(created.id);
          const serialized = JSON.stringify(final.events);
          assert.notInclude(serialized, "http-secret-token");
          assert.include(serialized, "REDACTED");
          const longEvent = final.events.find((event) =>
            event.message.startsWith("yyy"),
          );
          assert.isDefined(longEvent);
          assert.isAtMost(
            new TextEncoder().encode(longEvent.message).length,
            4096,
          );
        }),
    ),
  );

  it.live(
    "deletes a terminal deployment asynchronously over HTTP and exposes deletion state",
    () =>
      Effect.gen(function* () {
        const deleteGate = yield* Deferred.make<void>();
        yield* withHttp(
          {
            deploy: () =>
              Effect.gen(function* () {
                yield* Effect.void;
                return outputs;
              }),
            delete: () => Deferred.await(deleteGate),
          },
          (handler, waitForSnapshot, waitForTerminal) =>
            Effect.gen(function* () {
              const createdResponse = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {},
              });
              assert.strictEqual(createdResponse.status, 202);
              const created = Schema.decodeUnknownSync(DeploymentCreated)(
                yield* readJson(createdResponse),
              );
              const final = yield* waitForTerminal(created.id);
              assert.strictEqual(final.status, "succeeded");
              assert.strictEqual(final.deletion.state, "none");

              const acceptedResponse = yield* sendJson(
                handler,
                "/deployments/" + created.id,
                { method: "DELETE" },
              );
              assert.strictEqual(acceptedResponse.status, 202);
              const accepted = yield* readSnapshot(acceptedResponse);
              assert.strictEqual(accepted.id, created.id);
              assert.strictEqual(accepted.status, "succeeded");
              assert.strictEqual(accepted.deletion.state, "deleting");
              assert.isString(accepted.deletion.startedAt);
              assert.isNull(accepted.deletion.finishedAt);
              assert.include(
                accepted.events.map((event) => event.message),
                "Deletion started",
              );

              const conflictResponse = yield* sendJson(
                handler,
                "/deployments",
                { method: "POST", body: {} },
              );
              assert.strictEqual(conflictResponse.status, 409);
              const conflict = Schema.decodeUnknownSync(ConnectorConflict)(
                yield* readJson(conflictResponse),
              );
              assert.strictEqual(conflict.kind, "active_operation");

              yield* Deferred.succeed(deleteGate, undefined);
              const deleted = yield* waitForSnapshot(
                created.id,
                (snapshot) => snapshot.deletion.state === "deleted",
              );
              assert.isString(deleted.deletion.finishedAt);
              assert.include(
                deleted.events.map((event) => event.message),
                "Deletion completed",
              );

              const listResponse = yield* sendJson(handler, "/deployments");
              assert.strictEqual(listResponse.status, 200);
              const summaries = yield* readSummaries(listResponse);
              assert.ok(
                summaries.every((summary) => summary.id !== created.id),
              );
            }),
        );
      }),
  );

  it.live(
    "rejects deletion of an active deployment and reports missing deployments",
    () =>
      Effect.gen(function* () {
        const deployGate = yield* Deferred.make<void>();
        yield* withHttp(
          {
            deploy: () =>
              Effect.gen(function* () {
                yield* Deferred.await(deployGate);
                return outputs;
              }),
          },
          (handler, waitForSnapshot, waitForTerminal) =>
            Effect.gen(function* () {
              const createdResponse = yield* sendJson(handler, "/deployments", {
                method: "POST",
                body: {},
              });
              const created = Schema.decodeUnknownSync(DeploymentCreated)(
                yield* readJson(createdResponse),
              );
              yield* waitForSnapshot(
                created.id,
                (snapshot) => snapshot.status === "running",
              );
              const conflictResponse = yield* sendJson(
                handler,
                "/deployments/" + created.id,
                { method: "DELETE" },
              );
              assert.strictEqual(conflictResponse.status, 409);
              const conflict = Schema.decodeUnknownSync(ConnectorConflict)(
                yield* readJson(conflictResponse),
              );
              assert.strictEqual(conflict.kind, "deployment_not_deletable");

              const missingResponse = yield* sendJson(
                handler,
                "/deployments/unknown-id",
                { method: "DELETE" },
              );
              assert.strictEqual(missingResponse.status, 404);
              const missing = Schema.decodeUnknownSync(ConnectorNotFound)(
                yield* readJson(missingResponse),
              );
              assert.strictEqual(missing.kind, "deployment");

              yield* Deferred.succeed(deployGate, undefined);
              yield* waitForTerminal(created.id);
            }),
        );
      }),
  );
});
