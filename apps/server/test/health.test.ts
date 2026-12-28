import { assert, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { Api } from "../src/api.ts";
import { SystemLive } from "../src/server.ts";

const makeClient = HttpApiTest.groups(Api, ["system"]);

layer(Layer.mergeAll(SystemLive, HttpServer.layerServices))(
  "SystemApi",
  (it) => {
    it.effect("returns healthy status", () =>
      Effect.gen(function* () {
        const client = yield* makeClient;

        const health = yield* client.health();

        assert.deepStrictEqual(health, { status: "ok" });
      }),
    );
  },
);
