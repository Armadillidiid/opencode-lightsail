# Existing-VPC network egress and NAT improvements

Improve synthesis-time network resolution so deployments into an existing VPC accept either active internet-gateway (IGW) or NAT-gateway egress, harden route and VPC Block Public Access validation, and collapse the overlapping EC2 client injection seams. This plan keeps the existing-network-only, IPv4-only, and current ingress model.

It covers `packages/infra`, the connector deployment path where outputs and clients cross boundaries, tests, and operator documentation. It does not add managed VPC provisioning or change SSH/Caddy/Tailscale exposure behavior.

## Terms

- **VPC and subnet selection**: the synthesis-time resolver that picks an existing IPv4 subnet and reports its VPC, subnet, Availability Zone, and egress kind. See [GLOSSARY.md](../../GLOSSARY.md).
- **Egress kind**: whether the selected subnet reaches the IPv4 internet through an internet gateway (`igw`) or a NAT gateway (`nat`).
- **IGW placement**: an existing subnet whose effective route table has an active `0.0.0.0/0` route to an `igw-` target.
- **NAT placement**: an existing subnet whose effective route table has an active `0.0.0.0/0` route to a `nat-` target.

## Decisions

### Network ownership and discovery

- Keep the existing-VPC invariant: the stack creates no VPC, subnet, internet gateway, NAT gateway, route table, or IPv6 resource.
- Keep VPC discovery order unchanged: explicit `subnetId`, then the region default VPC, then the region's only VPC. Zero or ambiguous VPCs without `subnetId` still fail with actionable errors.
- A candidate subnet must exist, report `State: available` when present, have `SubnetId`, `VpcId`, and an Availability Zone, and its Availability Zone must offer the configured `instanceType` through `DescribeInstanceTypeOfferings`.
- Use the subnet's effective route table: explicit subnet association, else the VPC main route table, else the single route table. An explicitly associated table with no egress must not fall back to the main table.
- Accept only a `0.0.0.0/0` route whose target is an internet gateway (`GatewayId` starting `igw-`) or a NAT gateway (`NatGatewayId` starting `nat-`). Reject transit-gateway, instance, network-interface, VPC-peering, missing-target, and other targets.
- Require route `State === "active"`. A missing route state is not treated as active. Record inactive or blackholed routes with the subnet, target ID, and state so aggregate failures name the dead route.
- Keep current synchronous, no-wait synthesis: no resources are created or repaired, and no WaitCondition or capacity retry is added.

### Selection preference and exposure compatibility

- Pass the resolved `exposure` into network resolution. No new CDK context or request fields are added; `exposure` is already validated config.
- For `exposure=tailscale`, both IGW and NAT candidates are eligible. Prefer IGW over NAT in both default-VPC and only-VPC discovery. Sort within an egress kind by subnet ID so selection is deterministic.
- For `exposure=caddy`, only IGW candidates are eligible. If only NAT candidates exist, fail with a clear message that Caddy requires a public IGW subnet and that Tailscale exposure can use NAT.
- Explicit `subnetId` uses the same validation and exposure compatibility rules as discovery. Pinning a NAT subnet with `exposure=caddy` is rejected; pinning a NAT or IGW subnet with `exposure=tailscale` is accepted only if all other checks pass.
- This deliberately differs from KiroCrew's NAT-first only-VPC fallback. Existing IGW selection order remains stable for current public-subnet deployments.
- Keep the existing SSH ingress security-group rules unchanged in both exposure modes. Document that a NAT-placed instance has no public IPv4 address, so direct internet SSH is unavailable even though TCP 22 remains open in the security group; SSM Session Manager remains the administrative path. Tailscale outbound connectivity provides Serve/Funnel access.

### Route and Block Public Access validation

- Use effective per-subnet VPC Block Public Access state from `Subnet.BlockPublicAccessStates.InternetGatewayBlockMode` on the `DescribeSubnets` rows instead of the global `DescribeVpcBlockPublicAccessOptions` and `DescribeVpcBlockPublicAccessExclusions` checks. Remove those two commands from the resolver surface and required synthesis permissions.
- For IGW candidates, reject when the subnet's effective BPA mode is `block-ingress` or `block-bidirectional`; allow `off`, missing state, or an effective non-blocking/off state. Missing state is treated as not blocked, matching KiroCrew's compatibility behavior for older API responses.
- For NAT candidates, resolve each route's NAT gateway with `DescribeNatGateways` using the route target IDs. Read the NAT gateway's `SubnetId`, fetching missing gateway-subnet rows through `DescribeSubnets` when needed. Reject the candidate when the gateway subnet's effective BPA mode is `block-bidirectional`; allow `block-ingress` or `off` because those allow NAT gateway egress.
- If the NAT gateway lookup fails, treat the NAT subnet as not cut off, matching KiroCrew's shared-VPC participant behavior where `DescribeNatGateways` may be denied. Document this limitation next to the required permissions.
- Do not perform a NAT gateway lookup for IGW candidates. Required synthesis permissions are `ec2:DescribeVpcs`, `ec2:DescribeSubnets`, `ec2:DescribeRouteTables`, `ec2:DescribeInstanceTypeOfferings`, and `ec2:DescribeNatGateways`; remove `DescribeVpcBlockPublicAccessOptions` and `DescribeVpcBlockPublicAccessExclusions` from the documented resolver requirement.

### Resolver result and dependency seam

- Extend `ResolvedNetwork` with `egressKind: "igw" | "nat"`. The stack uses this kind to decide subnet import mode, public-IP/EIP wiring, and output behavior.
- Add `exposure` to `ResolveNetworkInput`; `resolveStackNetwork` passes `config.exposure`.
- Collapse the resolver client seam to one form: `resolveNetwork(input, { client })` and `resolveStackNetwork(config, { client })`. Remove `input.client`, `input.ec2Client`, the client-as-deps shorthand, and default EC2 client construction from the resolver.
- `packages/infra/bin/app.ts` and the server's `CdkToolkit` adapter remain the only entry points that construct an `EC2Client`; `buildOpenCodeBazookApp` keeps one explicit required `ec2Client` input and forwards it as `{ client }`.
- Keep the connector's existing profile-aware EC2 client factory as its adapter test seam; do not add a second resolver-side dependency path.

### Stack, EIP, DNS, and outputs

- Import the selected subnet as a public subnet for `igw` and as a private/egress subnet for `nat`, so CDK places the Instance in the correct subnet and does not request a public IP for NAT placement.
- Create the `CfnEIP` and `CfnEIPAssociation` only for IGW placement. NAT placement allocates no Elastic IP and creates no public IPv4 address.
- Keep the five-output contract in every deployment. For NAT placement, emit `PublicIp` as an empty string (`""`), because there is no public IPv4 address. `DeploymentOutputs` remains a five-required-string schema and no connector contract shape changes.
- Route 53 A records remain only for `exposure=caddy` with `dnsMode=route53`, which can only resolve to IGW placement. `tlsMode=http` remains Caddy-only. For NAT placement, `Hostname` and `OpenCodeUrl` are the Tailscale values and `OpenCodeUrl` does not use `PublicIp`.
- Keep `OpenCodeUrl` derivation unchanged for IGW placement. Keep DNS and bootstrap behavior unchanged apart from the conditional EIP type.
- The security group remains IPv4-only with all IPv4 egress; no new NAT, ingress, or IPv6 rules are created.

### Non-goals

- No stack-managed VPC/subnet/IGW/NAT creation.
- No IPv6/dual-stack support.
- No SSH removal, opt-in SSH CIDR change, or security-group ingress redesign.
- No automatic AZ capacity retry, WaitCondition, private DNS preflight, or Route 53 public/private zone check.
- No load balancer, NAT instance, transit gateway, VPC peering, or private link support.

## Implementation slices

1. **Resolver core (`packages/infra/lib/network/resolve-network.ts`)**
   - Replace the public-IGW-only route validator with route classification into `igw`/`nat` plus dead/unsupported-route reporting.
   - Add `DescribeNatGatewaysCommand` to `Ec2Command`/`Ec2Response`; remove the BPA options/exclusions commands and response fields; parse effective subnet BPA state.
   - Add `egressKind` to `ResolvedNetwork`; add `exposure` to `ResolveNetworkInput`; enforce IGW-only filtering for Caddy and IGW-first/NAT-second sorting for Tailscale.
   - Apply the same route, AZ, BPA, and exposure checks to explicit-subnet pins.
   - Remove all EC2 client construction and alias input from the resolver; require `{ client }`.

2. **Stack and app wiring (`packages/infra/lib/stack/network.ts`, `instance.ts`, `types.ts`, `outputs.ts`, `stack.ts`, `build-app.ts`, `bin/app.ts`)**
   - Pass `exposure` and `egressKind` through the resolver/stack boundary.
   - Make EIP resources conditional and adapt Route 53 creation and outputs to the conditional type.
   - Place the Instance in the IGW or NAT subnet; ensure NAT placement has no public IPv4 address.
   - Emit `PublicIp: ""` for NAT while preserving all five output names.
   - Update comments and stack docs that still say "public subnet only" or "always EIP".

3. **Connector and contracts**
   - Verify `DeploymentOutputs` still accepts all five string outputs with `PublicIp: ""`; update tests/fixtures only if needed, not the schema shape.
   - Confirm the server deployment adapter continues to construct the profile-aware EC2 client and passes it through the one `ec2Client` builder input; no duplicate resolver DI forms remain.

4. **Tests**
   - Rewrite/extend `packages/infra/test/network/resolve-network.test.ts`: NAT and IGW routes; strict active-state check; explicit-association override; IGW-first order in default and only VPC; subnet-ID tie-break; Caddy filters NAT; Tailscale accepts NAT; explicit NAT+Caddy rejection; per-subnet BPA block/allow cases; NAT gateway-subnet `block-bidirectional`, `block-ingress`, missing-state, missing-subnet lookup, and lookup-failure cases; blackhole naming; no BPA options/exclusions calls; `DescribeNatGateways` only for NAT.
   - Update `packages/infra/test/stack/stack.test.ts` fixtures and assertions for `egressKind`; prove IGW still gets EIP/association/PublicIp/DNS, NAT gets no EIP/EIPAssociation, NAT emits empty `PublicIp`, exactly five outputs remain, and no VPC resources are created.
   - Update `packages/infra/test/app/build-app.test.ts` and server `cdk-toolkit` tests for the new client seam, `exposure` forwarding, and empty `PublicIp` output acceptance.
   - Keep typecheck, lint, format, and full Vitest runs green.

5. **Docs and domain records**
   - `GLOSSARY.md` terms for Instance, Exposure mode, VPC and subnet selection, and Egress kind are already updated to the agreed model.
   - `docs/adr/0004-existing-vpc-egress-and-nat.md` records the decision amending ADR 0002's compute/network, DNS/outputs, and related consequences; ADR 0002 links to it.
   - Update `README.md`, `docs/architecture.md`, and `docs/runbook.md`: existing-network requirements, selection order, BPA/NAT checks, required EC2 permissions, NAT/Tailscale compatibility, EIP behavior, empty `PublicIp`, and SSH caveat for NAT placement.
   - Do not rewrite historical plan docs; note this plan supersedes their networking assumptions where relevant.

## Acceptance criteria

- A region default VPC with both usable IGW and NAT subnets selects the IGW subnet; an only-VPC with both also selects IGW first; ties break by subnet ID.
- Caddy never selects or accepts a NAT subnet; Tailscale accepts a NAT-only VPC and emits no EIP.
- A NAT deployment has no public IPv4, no Elastic IP, and `PublicIp: ""`, while still returning all five outputs and the Tailscale URL.
- A route with `State` missing, `blackhole`, or non-active fails with the offending target named.
- Subnet BPA and NAT gateway-subnet BPA checks use effective per-subnet state; `DescribeVpcBlockPublicAccessOptions/Exclusions` are not called.
- `resolveNetwork` has exactly one client seam (`{ client }`) and never constructs an `EC2Client`.
- All existing tests plus new coverage pass, and documentation no longer claims every placement is a public subnet with an Elastic IP.
