# Contracts package

`@opencode-bazook/contracts` owns the browser-safe shared Effect Schema and HttpApi contracts for the Local connector. Read root [AGENTS.md](../../AGENTS.md) and [module conventions](../../docs/internal/module-conventions.md) before changing it.

## Package boundary

- Depend only on `effect` and local `.ts` modules. No workspace package dependencies, Node APIs, server/web/client-runtime imports, I/O, runtime services, or side effects. `test/import-boundaries.test.ts` enforces this together with the exact workspace dependency sections.
- The only public entrypoint is the root barrel `"."` (`src/index.ts`). Add modules under `src/` and re-export them from `src/index.ts`; consumers import canonical values and types from `@opencode-bazook/contracts`, never deep paths or aliases.
- Shared pure contracts, parsing, and encoding used by server, client-runtime, and web belong here. Browser-safe Effect runtime and transport primitives belong in `packages/client-runtime`; server-only validation and adapters belong in `apps/server` or `packages/infra`. There is no generic util/lib package.

## Schema and error conventions

- Struct contracts use a PascalCase schema value plus a same-name interface; literal unions and scalar contracts use a PascalCase schema value plus a `typeof X.Type` type alias. Annotate exported wire schemas and literals with stable `"Connector.<Name>"` identifiers.
- Reusable exported field schemas use descriptive `*Schema` names (`HostnameSchema`, `RegionSchema`); private regexes stay module-private. Export one canonical schema identity; do not create duplicate schemas or aliases such as `FooSchema` for a `Foo` contract.
- Wire errors are `Schema.TaggedError` values with safe fields and `httpApiStatus` where HTTP status is part of the contract; connector wire errors use the `Connector*` name prefix. Client-only parsing errors such as `ConnectorFragmentError` and `InvalidConnectorPort` carry no HTTP status.
- The deployment request contract and infra config must stay in parity for shared fields; `apps/server/test/deployment-contract-parity.test.ts` enforces identical accept/reject behavior. `deploymentId` is infra-only: it is absent from `DeploymentRequest` and rejected by the contract.

## Tests

- Add focused behavior tests in `test/<module>.test.ts` for every schema or contract change.
- Update `test/import-boundaries.test.ts` whenever package imports, workspace dependencies, or allowed source imports change.
