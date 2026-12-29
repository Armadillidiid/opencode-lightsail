# Existing-VPC network egress and NAT support

The deployment kept ADR 0002's existing-VPC-only model but assumed every placement was a public IPv4 subnet with an internet gateway and Elastic IP. This decision accepts private NAT-gateway egress as well, with IGW preferred and NAT used when no usable public subnet exists.

Amends the compute/network, DNS/outputs, and related consequences in [ADR 0002](0002-opencode-bazook-on-ec2.md). The stack still creates no VPC, subnet, internet gateway, or NAT resources; IPv4-only and current SSH ingress remain unchanged.

## Status

accepted (2026-12-29)

## Decision

- Existing-network ownership and VPC discovery stay unchanged: explicit `subnetId`, default VPC, or the region's only VPC. No VPC, subnet, internet gateway, NAT gateway, or route-table resources are created.
- A usable subnet needs an effective route table with an active IPv4 `0.0.0.0/0` route to an internet gateway (`igw-`) or NAT gateway (`nat-`). Missing or non-active route `State` is rejected. Transit-gateway, instance, network-interface, peering, and other targets are rejected. Explicit `subnetId` pins use the same route, Availability Zone, BPA, and exposure checks as discovery.
- Both default-VPC and only-VPC discovery prefer IGW over NAT, then sort by subnet ID. Caddy exposure accepts only IGW placements; Tailscale accepts either.
- Effective per-subnet VPC Block Public Access state comes from each subnet's `BlockPublicAccessStates`. IGW candidates are blocked by `block-ingress`/`block-bidirectional`; `off` and missing state allow them. NAT candidates resolve the route's NAT gateway with `DescribeNatGateways` and are blocked only when the gateway subnet is `block-bidirectional`; `block-ingress`, `off`, and missing state allow them. `DescribeNatGateways` is the added synthesis permission; the global BPA options/exclusions calls are removed. Any failure to resolve the gateway subnet's BPA state — a `DescribeNatGateways` or gateway-subnet `DescribeSubnets` error, or a lookup with no matching NAT gateway or gateway subnet — counts as not cut off, including denied `DescribeNatGateways` on shared VPCs.
- IGW placements keep the Elastic IP, association, Route 53 target, and populated `PublicIp` output. NAT placements allocate no Elastic IP, have no public IPv4 address, require Tailscale exposure, and emit `PublicIp` as an empty string while preserving all five stack outputs.
- The resolver takes one explicit EC2 client seam (`{ client }`); only the CLI and connector entry points construct a real client.

## Considered options

- **Keep public-only.** Rejected because private-only and corporate VPCs with NAT egress cannot deploy, even though Tailscale and SSM need no inbound public path.
- **Create a managed VPC.** Rejected to keep network ownership with the operator and avoid creating IGW/NAT/route resources in the stack.
- **Use KiroCrew's NAT-first only-VPC preference.** Rejected to preserve existing public-subnet behavior, direct SSH familiarity, and Caddy compatibility; IGW remains preferred wherever usable.
- **Keep an Elastic IP on NAT placements.** Rejected because it costs money without providing reachability.

## Consequences

- A NAT-placed instance has no direct internet SSH despite the unchanged TCP 22 security-group rule; operators use SSM Session Manager. Tailscale Serve/Funnel works over outbound NAT egress.
- `PublicIp` is an empty string for NAT placements; consumers of the five-output contract must not assume a public address. Existing public deployments keep the same IGW preference order.
- Synthesis now uses `ec2:DescribeNatGateways` when NAT candidates exist; the BPA options/exclusions permissions are no longer part of the resolver contract. Any failure to resolve the NAT gateway or its subnet's BPA state is treated as not cut off, including denied lookups on shared VPCs.
