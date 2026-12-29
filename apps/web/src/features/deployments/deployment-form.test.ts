import { describe, expect, it } from "vitest";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorTimeout,
  ConnectorUnreachable,
} from "@opencode-bazook/client-runtime/connector/failure";
import type { DeploymentRequest } from "@opencode-bazook/contracts";
import { Result } from "effect";
import {
  AccessModes,
  accessModeOf,
  createDeploymentForm,
  DefaultInstancePreset,
  DefaultInstanceType,
  deploymentFormView,
  DeploymentSteps,
  describeDeploymentError,
  describeDeploymentFailure,
  formatInstanceHourlyPrice,
  formatInstanceMonthlyPrice,
  initialDeploymentFormState,
  initialDeploymentSubmitState,
  InstancePricingNote,
  InstancePresets,
  resolveInstancePreset,
  summarizeDeploymentAccess,
  summarizeDeploymentRegion,
  type DeploymentFormController,
  type DeploymentFormState,
  type DeploymentFormSubmitEffects,
  type DeploymentStep,
} from "./deployment-form.ts";
import { deploymentProgressTarget } from "./deployment-routes.ts";

const missingHostnameMessage =
  "Enter a hostname for Caddy Domain, such as opencode.example.com.";
const invalidHostnameMessage =
  "Use a bare lowercase hostname without a scheme, such as opencode.example.com.";
const missingHostedZoneIdMessage =
  "Enter a Route 53 hosted zone ID, such as Z1234567890ABC.";
const invalidHostedZoneIdMessage =
  "Use a Route 53 hosted zone ID like Z1234567890ABC.";
const invalidRegionMessage =
  "Use an AWS region code such as us-east-1 (lowercase letters, hyphens, and a trailing number).";
const invalidInstanceTypeMessage =
  "Choose a supported instance type such as t3.medium.";

const withFormState = (
  changes: Partial<DeploymentFormState>,
): DeploymentFormState => ({
  ...initialDeploymentFormState,
  ...changes,
});

const advanceToStep = (
  controller: DeploymentFormController,
  target: DeploymentStep,
): void => {
  let guard: number = DeploymentSteps.length;
  while (controller.getSnapshot().state.step !== target && guard > 0) {
    controller.next();
    guard -= 1;
  }
  if (controller.getSnapshot().state.step !== target) {
    throw new Error(`Could not advance to the ${target} step`);
  }
};

const submitCapturingRequest = async (
  controller: DeploymentFormController,
  id = "dep-1",
): Promise<{ requests: DeploymentRequest[]; created: string[] }> => {
  const requests: DeploymentRequest[] = [];
  const created: string[] = [];
  await controller.submit({
    createDeployment: async (request) => {
      requests.push(request);
      return Result.succeed({ id });
    },
    onCreated: (createdId) => {
      created.push(createdId);
    },
  });
  return { requests, created };
};

const controllerWithAccessErrors = (): DeploymentFormController => {
  const controller = createDeploymentForm();
  advanceToStep(controller, "access");
  controller.selectAccessMode("domain");
  controller.setDnsMode("route53");
  controller.next();
  return controller;
};

const deferred = <A>() => {
  let resolve: (value: A) => void = () => {};
  const promise = new Promise<A>((settleResolve) => {
    resolve = settleResolve;
  });
  return { promise, resolve };
};

const invalidHostnameCases: ReadonlyArray<readonly [string, string]> = [
  ["a scheme", "https://opencode.example.com"],
  ["uppercase letters", "OpenCode.example.com"],
  ["an underscore", "opencode_example.com"],
];

const thrownCreateDeploymentCases: ReadonlyArray<
  readonly [string, DeploymentFormSubmitEffects["createDeployment"]]
> = [
  [
    "throws synchronously",
    () => {
      throw new Error("boom");
    },
  ],
  [
    "rejects",
    async () => {
      throw new Error("boom");
    },
  ],
];

describe("deployment form request building", () => {
  it("builds the default credential-free Caddy HTTP request", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");

    const { requests, created } = await submitCapturingRequest(controller);

    expect(requests).toEqual([
      {
        instanceType: DefaultInstanceType,
        exposure: "caddy",
        tlsMode: "http",
      },
    ]);
    expect(created).toEqual(["dep-1"]);
    const request = requests[0];
    expect(request).not.toHaveProperty("stackId");
    expect(DefaultInstanceType).toBe("t3.medium");
    for (const forbidden of [
      "stackId",
      "hostname",
      "dnsMode",
      "hostedZoneId",
      "recordName",
      "instanceName",
      "subnetId",
      "region",
      "opencodeVersion",
      "bucketName",
      "backupRetentionDays",
      "tailscaleHostname",
      "tailscaleAccess",
      "tailscaleHttpsPort",
      "tailscaleAuthKeyParameterName",
      "password",
      "token",
    ]) {
      expect(request).not.toHaveProperty(forbidden);
    }
  });
});

describe("instance size presets", () => {
  it("defines x86_64 preset specs, fixed disk, pricing, and the default badge", () => {
    expect(
      InstancePresets.map((preset) => ({
        id: preset.id,
        name: preset.name,
        instanceType: preset.instanceType,
        vcpu: preset.vcpu,
        memoryGiB: preset.memoryGiB,
        diskGiB: preset.diskGiB,
        hourlyUsd: preset.hourlyUsd,
        monthlyUsd: preset.monthlyUsd,
        recommended: preset.recommended,
      })),
    ).toEqual([
      {
        id: "small",
        name: "Small",
        instanceType: "t3.small",
        vcpu: 2,
        memoryGiB: 2,
        diskGiB: 80,
        hourlyUsd: 0.0208,
        monthlyUsd: 15.18,
        recommended: false,
      },
      {
        id: "medium",
        name: "Medium",
        instanceType: "t3.medium",
        vcpu: 2,
        memoryGiB: 4,
        diskGiB: 80,
        hourlyUsd: 0.0416,
        monthlyUsd: 30.37,
        recommended: true,
      },
      {
        id: "large",
        name: "Large",
        instanceType: "t3.large",
        vcpu: 2,
        memoryGiB: 8,
        diskGiB: 80,
        hourlyUsd: 0.0832,
        monthlyUsd: 60.74,
        recommended: false,
      },
    ]);
    expect(DefaultInstancePreset.instanceType).toBe("t3.medium");
  });

  it("resolves presets by instance type and falls back to the default", () => {
    expect(resolveInstancePreset("t3.small").name).toBe("Small");
    expect(resolveInstancePreset(DefaultInstanceType).name).toBe("Medium");
    expect(resolveInstancePreset("t3.large").name).toBe("Large");
    expect(InstancePresets.filter((preset) => preset.recommended)).toEqual([
      DefaultInstancePreset,
    ]);
    expect(resolveInstancePreset("unknown").instanceType).toBe(
      DefaultInstanceType,
    );
    expect(resolveInstancePreset(undefined).instanceType).toBe(
      DefaultInstanceType,
    );
    expect(resolveInstancePreset(initialDeploymentFormState.instanceType)).toBe(
      DefaultInstancePreset,
    );
  });

  it("selects a preset that drives the review summary and submitted instanceType", async () => {
    const large = resolveInstancePreset("t3.large");
    const controller = createDeploymentForm();
    controller.selectInstanceType(large.instanceType);

    expect(
      resolveInstancePreset(controller.getSnapshot().state.instanceType).name,
    ).toBe("Large");
    advanceToStep(controller, "review");
    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]?.instanceType).toBe("t3.large");
  });

  it("formats approximate hourly and monthly us-east-1 pricing with a variance note", () => {
    expect(formatInstanceHourlyPrice(DefaultInstancePreset)).toBe(
      "~$0.0416/hr",
    );
    expect(formatInstanceMonthlyPrice(DefaultInstancePreset)).toBe(
      "~$30.37/mo",
    );
    expect(InstancePricingNote).toContain("us-east-1");
    expect(InstancePricingNote).toContain("Prices vary by deployment region");
  });
});

describe("deployment form transitions", () => {
  it("starts on the size step with defaults, idle submit state, and no errors", () => {
    const controller = createDeploymentForm();
    const snapshot = controller.getSnapshot();

    expect(snapshot.state).toEqual({
      step: "size",
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "http",
      hostname: "",
      dnsMode: "manual",
      hostedZoneId: "",
      region: "",
    });
    expect(snapshot.state).toEqual(initialDeploymentFormState);
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(snapshot.submitState.status).toBe("idle");
    expect(controller.getSnapshot()).toBe(snapshot);

    const view = deploymentFormView(snapshot);
    expect(view.state).toBe(snapshot.state);
    expect(view.hostnameError).toBeUndefined();
    expect(view.hostedZoneIdError).toBeUndefined();
    expect(view.regionError).toBeUndefined();
    expect(view.otherStepErrors).toEqual([]);
    expect(view.submitting).toBe(false);
    expect(view.submitFailure).toBeUndefined();
  });

  it("moves forward through Size → Access → Region → Review and back preserving values", () => {
    const controller = createDeploymentForm();
    controller.selectInstanceType("t3.large");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("access");

    controller.selectAccessMode("domain");
    controller.setHostname("opencode.example.com");
    controller.setDnsMode("route53");
    controller.setHostedZoneId("Z1234567890ABC");
    controller.next();
    const regionState = controller.getSnapshot().state;
    expect(regionState.step).toBe("region");
    expect(regionState.instanceType).toBe("t3.large");
    expect(regionState.tlsMode).toBe("auto");
    expect(regionState.hostname).toBe("opencode.example.com");
    expect(regionState.dnsMode).toBe("route53");
    expect(regionState.hostedZoneId).toBe("Z1234567890ABC");

    controller.setRegion("eu-west-1");
    controller.next();
    const reviewSnapshot = controller.getSnapshot();
    expect(reviewSnapshot.state.step).toBe("review");
    expect(reviewSnapshot.state.region).toBe("eu-west-1");
    expect(reviewSnapshot.state.instanceType).toBe("t3.large");

    controller.next();
    expect(controller.getSnapshot()).toBe(reviewSnapshot);

    controller.back();
    expect(controller.getSnapshot().state.step).toBe("region");
    expect(controller.getSnapshot().state.region).toBe("eu-west-1");
    controller.back();
    expect(controller.getSnapshot().state.step).toBe("access");
    expect(controller.getSnapshot().state.hostname).toBe(
      "opencode.example.com",
    );
    expect(controller.getSnapshot().state.hostedZoneId).toBe("Z1234567890ABC");
    controller.back();
    const sizeState = controller.getSnapshot().state;
    expect(sizeState.step).toBe("size");
    expect(sizeState.instanceType).toBe("t3.large");
  });

  it("blocks next on an invalid size step without advancing", () => {
    const controller = createDeploymentForm();
    controller.selectInstanceType("not an instance");
    controller.next();

    const snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("size");
    expect(snapshot.fieldErrors).toEqual([
      { field: "instanceType", message: invalidInstanceTypeMessage },
    ]);
    expect(deploymentFormView(snapshot).otherStepErrors).toEqual([
      { field: "instanceType", message: invalidInstanceTypeMessage },
    ]);
    expect(snapshot.submitState.status).toBe("idle");
  });

  it("blocks next on the review step when review validation fails", () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    controller.setRegion("not-a-region");
    controller.next();

    const snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("review");
    expect(snapshot.fieldErrors).toEqual([
      { field: "region", message: invalidRegionMessage },
    ]);
    expect(deploymentFormView(snapshot).regionError).toBe(invalidRegionMessage);
  });

  it("keeps snapshot identity until state changes and notifies subscribers until they unsubscribe", () => {
    const controller = createDeploymentForm();
    const initialSnapshot = controller.getSnapshot();
    expect(controller.getSnapshot()).toBe(initialSnapshot);

    let firstCalls = 0;
    let secondCalls = 0;
    const unsubscribeFirst = controller.subscribe(() => {
      firstCalls += 1;
    });
    const unsubscribeSecond = controller.subscribe(() => {
      secondCalls += 1;
    });

    controller.setHostname("opencode.example.com");
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(1);
    const hostnameSnapshot = controller.getSnapshot();
    expect(hostnameSnapshot).not.toBe(initialSnapshot);
    expect(controller.getSnapshot()).toBe(hostnameSnapshot);
    expect(hostnameSnapshot.state.hostname).toBe("opencode.example.com");

    controller.setHostname("opencode.example.com");
    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(1);
    expect(controller.getSnapshot()).toBe(hostnameSnapshot);

    controller.next();
    expect(firstCalls).toBe(2);
    expect(secondCalls).toBe(2);
    const accessSnapshot = controller.getSnapshot();
    expect(accessSnapshot.state.step).toBe("access");

    unsubscribeFirst();
    controller.setHostname("changed.example.com");
    expect(firstCalls).toBe(2);
    expect(secondCalls).toBe(3);
    expect(controller.getSnapshot().state.hostname).toBe("changed.example.com");

    unsubscribeSecond();
    controller.setHostname("again.example.com");
    expect(firstCalls).toBe(2);
    expect(secondCalls).toBe(3);
  });
});

describe("deployment form validation", () => {
  it("offers Caddy HTTP and Caddy Domain with manual DNS as the domain default", () => {
    expect(AccessModes).toEqual(["http", "domain"]);
    const controller = createDeploymentForm();
    const initial = controller.getSnapshot().state;
    expect(initial.exposure).toBe("caddy");
    expect(initial.tlsMode).toBe("http");
    expect(initial.dnsMode).toBe("manual");
    expect(accessModeOf(initial)).toBe("http");

    controller.selectAccessMode("domain");
    const domain = controller.getSnapshot().state;
    expect(accessModeOf(domain)).toBe("domain");
    expect(domain.exposure).toBe("caddy");
    expect(domain.tlsMode).toBe("auto");
    expect(domain.dnsMode).toBe("manual");

    controller.selectAccessMode("http");
    const http = controller.getSnapshot().state;
    expect(accessModeOf(http)).toBe("http");
    expect(http.tlsMode).toBe("http");
  });

  it("requires a hostname for Caddy Domain and distinguishes missing from invalid values", () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "access");
    controller.selectAccessMode("domain");
    controller.next();

    let snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("access");
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostname", message: missingHostnameMessage },
    ]);
    expect(deploymentFormView(snapshot).hostnameError).toBe(
      missingHostnameMessage,
    );

    controller.setHostname("https://opencode.example.com");
    expect(controller.getSnapshot().fieldErrors).toEqual([]);
    controller.next();
    snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("access");
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostname", message: invalidHostnameMessage },
    ]);
    expect(deploymentFormView(snapshot).hostnameError).toBe(
      invalidHostnameMessage,
    );
  });

  it.each(invalidHostnameCases)(
    "rejects a Caddy Domain hostname with %s",
    (_label, hostname) => {
      const controller = createDeploymentForm();
      advanceToStep(controller, "access");
      controller.selectAccessMode("domain");
      controller.setHostname(hostname);
      controller.next();

      const snapshot = controller.getSnapshot();
      expect(snapshot.state.step).toBe("access");
      expect(snapshot.fieldErrors).toEqual([
        { field: "hostname", message: invalidHostnameMessage },
      ]);
      expect(deploymentFormView(snapshot).hostnameError).toBe(
        invalidHostnameMessage,
      );
    },
  );

  it("requires a Route 53 hosted zone ID and distinguishes missing from invalid values", () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "access");
    controller.selectAccessMode("domain");
    controller.setHostname("opencode.example.com");
    controller.setDnsMode("route53");
    controller.setHostedZoneId(" ");
    controller.next();

    let snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("access");
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostedZoneId", message: missingHostedZoneIdMessage },
    ]);
    expect(deploymentFormView(snapshot).hostedZoneIdError).toBe(
      missingHostedZoneIdMessage,
    );

    controller.setHostedZoneId("not-a-zone");
    controller.next();
    snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("access");
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostedZoneId", message: invalidHostedZoneIdMessage },
    ]);
    expect(deploymentFormView(snapshot).hostedZoneIdError).toBe(
      invalidHostedZoneIdMessage,
    );
  });

  it("maps Caddy Domain with manual DNS and omits any hosted zone ID", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "access");
    controller.selectAccessMode("domain");
    controller.setHostname(" opencode.example.com ");
    controller.setDnsMode("manual");
    controller.setHostedZoneId("Z1234567890ABC");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("region");

    advanceToStep(controller, "review");
    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]).toEqual({
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });
    expect(requests[0]).not.toHaveProperty("hostedZoneId");
  });

  it("maps Caddy Domain with Route 53 DNS and sends the trimmed hosted zone ID", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "access");
    controller.selectAccessMode("domain");
    controller.setHostname(" opencode.example.com ");
    controller.setDnsMode("route53");
    controller.setHostedZoneId(" Z1234567890ABC ");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("region");

    advanceToStep(controller, "review");
    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]).toEqual({
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });

  it("ignores stale invalid domain fields when Caddy HTTP is selected", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "access");
    controller.selectAccessMode("domain");
    controller.setHostname("https://bad host");
    controller.setDnsMode("route53");
    controller.setHostedZoneId("bad-zone");
    controller.selectAccessMode("http");

    controller.next();
    expect(controller.getSnapshot().state.step).toBe("region");
    expect(controller.getSnapshot().fieldErrors).toEqual([]);
    expect(
      deploymentFormView(controller.getSnapshot()).hostnameError,
    ).toBeUndefined();

    advanceToStep(controller, "review");
    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]).toEqual({
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "http",
    });
  });

  it("trims whitespace before validating and submitting", async () => {
    const controller = createDeploymentForm();
    controller.selectInstanceType(" t3.large ");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("access");
    advanceToStep(controller, "review");
    controller.setRegion(" eu-west-1 ");

    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]).toEqual({
      instanceType: "t3.large",
      exposure: "caddy",
      tlsMode: "http",
      region: "eu-west-1",
    });
  });

  it("summarizes access for review with conditional DNS details", () => {
    const controller = createDeploymentForm();
    expect(summarizeDeploymentAccess(controller.getSnapshot().state)).toEqual({
      mode: "http",
      heading: "Caddy HTTP",
      exposure: "caddy",
      tlsMode: "http",
    });

    controller.selectAccessMode("domain");
    controller.setHostname(" opencode.example.com ");
    controller.setDnsMode("manual");
    controller.setHostedZoneId("Z1234567890ABC");
    expect(summarizeDeploymentAccess(controller.getSnapshot().state)).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });

    controller.setDnsMode("route53");
    controller.setHostedZoneId(" Z1234567890ABC ");
    expect(summarizeDeploymentAccess(controller.getSnapshot().state)).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });

  it("accepts a blank region as the account default and omits it from the request", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "region");
    controller.setRegion("   ");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("review");

    expect(
      summarizeDeploymentRegion(controller.getSnapshot().state, "us-east-1"),
    ).toEqual({
      mode: "default",
      heading: "Account default",
      region: "us-east-1",
    });

    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]).toEqual({
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "http",
    });
    expect(requests[0]).not.toHaveProperty("region");
  });

  it("trims an explicit region override and sends it in the request", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "region");
    controller.setRegion(" eu-west-1 ");
    controller.next();
    expect(controller.getSnapshot().state.step).toBe("review");

    expect(
      summarizeDeploymentRegion(controller.getSnapshot().state, "us-east-1"),
    ).toEqual({
      mode: "override",
      heading: "Explicit override",
      region: "eu-west-1",
    });

    const { requests } = await submitCapturingRequest(controller);
    expect(requests[0]?.region).toBe("eu-west-1");

    controller.back();
    controller.useDefaultRegion();
    expect(controller.getSnapshot().state.step).toBe("region");
    expect(controller.getSnapshot().state.region).toBe("");
  });

  it("blocks progression and shows friendly guidance for an invalid explicit region", () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "region");
    controller.setRegion("not-a-region");
    controller.next();

    const snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("region");
    expect(snapshot.fieldErrors).toEqual([
      { field: "region", message: invalidRegionMessage },
    ]);
    expect(deploymentFormView(snapshot).regionError).toBe(invalidRegionMessage);
  });
});

describe("deployment form error ownership", () => {
  it("clears only the hostname error when the hostname changes", () => {
    const controller = controllerWithAccessErrors();
    expect(controller.getSnapshot().fieldErrors).toEqual([
      { field: "hostname", message: missingHostnameMessage },
      { field: "hostedZoneId", message: missingHostedZoneIdMessage },
    ]);

    controller.setHostname("opencode.example.com");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostedZoneId", message: missingHostedZoneIdMessage },
    ]);
    const view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBeUndefined();
    expect(view.hostedZoneIdError).toBe(missingHostedZoneIdMessage);
  });

  it("clears only the hosted zone ID error when the hosted zone ID changes", () => {
    const controller = controllerWithAccessErrors();
    controller.setHostedZoneId("Z1234567890ABC");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([
      { field: "hostname", message: missingHostnameMessage },
    ]);
    const view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBe(missingHostnameMessage);
    expect(view.hostedZoneIdError).toBeUndefined();
  });

  it("clears only the region error and failed submit state when the region changes", async () => {
    const controller = createDeploymentForm({
      initialState: withFormState({
        step: "review",
        region: "not-a-region",
        instanceType: "not an instance",
      }),
    });
    await controller.submit({
      createDeployment: async () => Result.succeed({ id: "dep-1" }),
      onCreated: () => {},
    });
    const failedSnapshot = controller.getSnapshot();
    expect(failedSnapshot.fieldErrors).toHaveLength(2);
    expect(failedSnapshot.fieldErrors).toEqual(
      expect.arrayContaining([
        { field: "instanceType", message: invalidInstanceTypeMessage },
        { field: "region", message: invalidRegionMessage },
      ]),
    );
    expect(deploymentFormView(failedSnapshot).submitFailure?.kind).toBe(
      "validation",
    );

    controller.setRegion("us-east-1");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([
      { field: "instanceType", message: invalidInstanceTypeMessage },
    ]);
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    const view = deploymentFormView(snapshot);
    expect(view.regionError).toBeUndefined();
    expect(view.otherStepErrors).toEqual([
      { field: "instanceType", message: invalidInstanceTypeMessage },
    ]);
    expect(view.submitFailure).toBeUndefined();
  });

  it("clears all step errors when the access mode changes", () => {
    const controller = controllerWithAccessErrors();
    controller.selectAccessMode("http");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.state.tlsMode).toBe("http");
    const view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBeUndefined();
    expect(view.hostedZoneIdError).toBeUndefined();
    expect(view.otherStepErrors).toEqual([]);
  });

  it("clears all step errors when the DNS mode changes", () => {
    const controller = controllerWithAccessErrors();
    controller.setDnsMode("manual");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.state.dnsMode).toBe("manual");
  });

  it("clears all step errors when the instance size changes", () => {
    const controller = controllerWithAccessErrors();
    controller.selectInstanceType("t3.large");

    const snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.state.instanceType).toBe("t3.large");
  });

  it("clears field errors and failed submit state when navigating back", async () => {
    const controller = createDeploymentForm({
      initialState: withFormState({ step: "review", region: "not-a-region" }),
    });
    await controller.submit({
      createDeployment: async () => Result.succeed({ id: "dep-1" }),
      onCreated: () => {},
    });
    const failed = controller.getSnapshot();
    expect(failed.fieldErrors).toEqual([
      { field: "region", message: invalidRegionMessage },
    ]);
    expect(failed.submitState.status).toBe("failed");
    expect(deploymentFormView(failed).submitFailure?.kind).toBe("validation");

    controller.back();

    const snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("region");
    expect(snapshot.state.region).toBe("not-a-region");
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(deploymentFormView(snapshot).submitFailure).toBeUndefined();
  });
});

describe("deployment form submission", () => {
  it("reports local validation failures inline without calling createDeployment and recovers on edit", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    controller.selectAccessMode("domain");
    controller.setHostname("https://opencode.example.com");
    let calls = 0;
    const created: string[] = [];
    const effects: DeploymentFormSubmitEffects = {
      createDeployment: async () => {
        calls += 1;
        return Result.succeed({ id: "dep-1" });
      },
      onCreated: (id) => {
        created.push(id);
      },
    };

    await controller.submit(effects);

    expect(calls).toBe(0);
    expect(created).toEqual([]);
    let snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("review");
    expect(snapshot.state.hostname).toBe("https://opencode.example.com");
    expect(snapshot.submitState.status).toBe("failed");
    if (snapshot.submitState.status !== "failed") {
      throw new Error("expected failed submit state");
    }
    const failure = snapshot.submitState.failure;
    expect(failure.kind).toBe("validation");
    expect(failure.title).toBe("Check deployment settings");
    expect(failure.message).toBe(
      "Fix the invalid fields and retry. Your form values have been preserved.",
    );
    expect(failure.fieldErrors).toEqual([
      { field: "hostname", message: invalidHostnameMessage },
    ]);
    expect(snapshot.fieldErrors).toEqual(failure.fieldErrors);
    let view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBe(invalidHostnameMessage);
    expect(view.submitting).toBe(false);
    expect(view.submitFailure).toEqual(failure);

    controller.setHostname("opencode.example.com");
    snapshot = controller.getSnapshot();
    expect(snapshot.fieldErrors).toEqual([]);
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBeUndefined();
    expect(view.submitFailure).toBeUndefined();

    await controller.submit(effects);
    expect(calls).toBe(1);
    expect(created).toEqual(["dep-1"]);
    expect(controller.getSnapshot().submitState).toEqual(
      initialDeploymentSubmitState,
    );
  });

  it("returns the active submission promise and calls createDeployment once while pending", async () => {
    const pending = deferred<Result.Result<{ readonly id: string }, unknown>>();
    let calls = 0;
    const created: string[] = [];
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    const effects: DeploymentFormSubmitEffects = {
      createDeployment: () => {
        calls += 1;
        return pending.promise;
      },
      onCreated: (id) => {
        created.push(id);
      },
    };

    const first = controller.submit(effects);
    const second = controller.submit(effects);
    expect(second).toBe(first);
    expect(created).toEqual([]);

    await Promise.resolve();
    expect(calls).toBe(1);

    const pendingSnapshot = controller.getSnapshot();
    expect(pendingSnapshot.submitState).toEqual({ status: "submitting" });
    const pendingView = deploymentFormView(pendingSnapshot);
    expect(pendingView.submitting).toBe(true);
    expect(pendingView.submitFailure).toBeUndefined();

    controller.selectInstanceType("t3.small");
    controller.selectAccessMode("domain");
    controller.setHostname("changed.example.com");
    controller.setRegion("us-west-2");
    controller.back();
    controller.next();

    expect(controller.getSnapshot()).toBe(pendingSnapshot);
    expect(controller.getSnapshot().state.step).toBe("review");
    expect(controller.getSnapshot().state.instanceType).toBe(
      DefaultInstanceType,
    );
    expect(controller.getSnapshot().state.hostname).toBe("");
    expect(controller.getSnapshot().state.region).toBe("");

    pending.resolve(Result.succeed({ id: "dep-1" }));
    await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(created).toEqual(["dep-1"]);
    const finalSnapshot = controller.getSnapshot();
    expect(finalSnapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(finalSnapshot.state.step).toBe("review");
    expect(finalSnapshot.state.instanceType).toBe(DefaultInstanceType);
    expect(finalSnapshot.state.hostname).toBe("");
    expect(finalSnapshot.state.region).toBe("");
    expect(deploymentFormView(finalSnapshot).submitting).toBe(false);
  });

  it("returns the active submission and ignores edits from a reentrant submitting listener", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    const stateBeforeSubmit = controller.getSnapshot().state;
    let calls = 0;
    const created: string[] = [];
    const effects: DeploymentFormSubmitEffects = {
      createDeployment: async () => {
        calls += 1;
        return Result.succeed({ id: "dep-1" });
      },
      onCreated: (id) => {
        created.push(id);
      },
    };
    let reentered = false;
    let notifications = 0;
    let listenerSubmitting = false;
    let listenerState: DeploymentFormState | undefined;
    let listenerSubmission: Promise<void> | undefined;
    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
      const snapshot = controller.getSnapshot();
      if (!reentered && snapshot.submitState.status === "submitting") {
        reentered = true;
        listenerSubmitting = deploymentFormView(snapshot).submitting;
        listenerSubmission = controller.submit(effects);
        controller.setHostname("changed.example.com");
        controller.selectInstanceType("t3.small");
        controller.setRegion("us-west-2");
        controller.back();
        controller.next();
        listenerState = controller.getSnapshot().state;
      }
    });

    const submission = controller.submit(effects);
    expect(reentered).toBe(true);
    expect(notifications).toBe(1);
    expect(listenerSubmitting).toBe(true);
    expect(listenerSubmission).toBe(submission);
    expect(listenerState).toEqual(stateBeforeSubmit);
    expect(controller.getSnapshot().state).toEqual(stateBeforeSubmit);

    await Promise.resolve();
    expect(calls).toBe(1);
    expect(created).toEqual([]);
    expect(deploymentFormView(controller.getSnapshot()).submitting).toBe(true);

    await submission;
    unsubscribe();

    expect(calls).toBe(1);
    expect(created).toEqual(["dep-1"]);
    expect(notifications).toBe(2);
    const finalSnapshot = controller.getSnapshot();
    expect(finalSnapshot.state).toEqual(stateBeforeSubmit);
    expect(finalSnapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(deploymentFormView(finalSnapshot).submitting).toBe(false);
  });

  it("ignores edits and navigation while a submission is pending", async () => {
    const pending = deferred<Result.Result<{ readonly id: string }, unknown>>();
    const controller = createDeploymentForm();
    controller.selectInstanceType("t3.large");
    advanceToStep(controller, "review");
    controller.setRegion("eu-west-1");
    const stateBeforeSubmit = controller.getSnapshot().state;
    let notifications = 0;
    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
    });

    const submission = controller.submit({
      createDeployment: () => pending.promise,
      onCreated: () => {},
    });
    const pendingSnapshot = controller.getSnapshot();
    expect(notifications).toBe(1);
    expect(pendingSnapshot.state).toEqual(stateBeforeSubmit);
    expect(pendingSnapshot.submitState).toEqual({ status: "submitting" });

    controller.selectInstanceType("t3.small");
    controller.selectAccessMode("domain");
    controller.setHostname("changed.example.com");
    controller.setDnsMode("route53");
    controller.setHostedZoneId("Z1234567890ABC");
    controller.setRegion("us-west-2");
    controller.useDefaultRegion();
    controller.back();
    controller.next();

    expect(controller.getSnapshot()).toBe(pendingSnapshot);
    expect(notifications).toBe(1);
    expect(controller.getSnapshot().state).toEqual(stateBeforeSubmit);

    pending.resolve(Result.succeed({ id: "dep-2" }));
    await submission;
    unsubscribe();
    const finalSnapshot = controller.getSnapshot();
    expect(finalSnapshot.state).toEqual(stateBeforeSubmit);
    expect(finalSnapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(notifications).toBe(2);
  });

  it("keeps the submitting snapshot locked through onCreated and publishes idle after it returns", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    const requests: DeploymentRequest[] = [];
    const created: string[] = [];
    const createDeployment: DeploymentFormSubmitEffects["createDeployment"] =
      async (request) => {
        requests.push(request);
        return Result.succeed({ id: `dep-${requests.length}` });
      };
    const firstEffects: DeploymentFormSubmitEffects = {
      createDeployment,
      onCreated: (id) => {
        created.push(id);
        const snapshot = controller.getSnapshot();
        expect(snapshot.submitState).toEqual({ status: "submitting" });
        const view = deploymentFormView(snapshot);
        expect(view.submitting).toBe(true);
        expect(view.submitFailure).toBeUndefined();
        expect(snapshot.state.step).toBe("review");
        expect(snapshot.state.hostname).toBe("");
        expect(snapshot.state.instanceType).toBe(DefaultInstanceType);
        expect(snapshot.state.region).toBe("");

        controller.setHostname("ignored.example.com");
        controller.selectInstanceType("t3.small");
        controller.setRegion("us-west-2");
        controller.back();
        controller.next();

        const afterIgnored = controller.getSnapshot();
        expect(afterIgnored).toBe(snapshot);
        expect(afterIgnored.submitState).toEqual({ status: "submitting" });
        expect(afterIgnored.state.step).toBe("review");
        expect(afterIgnored.state.hostname).toBe("");
        expect(afterIgnored.state.instanceType).toBe(DefaultInstanceType);
        expect(afterIgnored.state.region).toBe("");
      },
    };
    const resubmitEffects: DeploymentFormSubmitEffects = {
      createDeployment,
      onCreated: (id) => {
        created.push(id);
      },
    };

    await controller.submit(firstEffects);
    expect(created).toEqual(["dep-1"]);
    expect(requests).toHaveLength(1);
    const afterSuccess = controller.getSnapshot();
    expect(afterSuccess.state.step).toBe("review");
    expect(afterSuccess.state.hostname).toBe("");
    expect(afterSuccess.submitState).toEqual(initialDeploymentSubmitState);
    expect(deploymentFormView(afterSuccess).submitting).toBe(false);

    controller.setRegion("eu-west-1");
    await controller.submit(resubmitEffects);

    expect(created).toEqual(["dep-1", "dep-2"]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toHaveProperty("region");
    expect(requests[1]?.region).toBe("eu-west-1");
    expect(controller.getSnapshot().submitState).toEqual(
      initialDeploymentSubmitState,
    );
  });

  it("releases the lock and publishes idle when onCreated throws", async () => {
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    controller.setRegion("eu-west-1");
    let calls = 0;
    let onCreatedCalls = 0;
    const submission = controller.submit({
      createDeployment: async () => {
        calls += 1;
        return Result.succeed({ id: "dep-1" });
      },
      onCreated: () => {
        onCreatedCalls += 1;
        expect(controller.getSnapshot().submitState).toEqual({
          status: "submitting",
        });
        expect(deploymentFormView(controller.getSnapshot()).submitting).toBe(
          true,
        );
        throw new Error("onCreated failed");
      },
    });

    await expect(submission).rejects.toThrow("onCreated failed");
    expect(calls).toBe(1);
    expect(onCreatedCalls).toBe(1);
    const snapshot = controller.getSnapshot();
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    expect(snapshot.state.step).toBe("review");
    expect(snapshot.state.region).toBe("eu-west-1");
    expect(deploymentFormView(snapshot).submitting).toBe(false);

    controller.setRegion("us-west-2");
    expect(controller.getSnapshot().state.region).toBe("us-west-2");
    const requests: DeploymentRequest[] = [];
    const created: string[] = [];
    await controller.submit({
      createDeployment: async (request) => {
        requests.push(request);
        return Result.succeed({ id: "dep-2" });
      },
      onCreated: (id) => {
        created.push(id);
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.region).toBe("us-west-2");
    expect(created).toEqual(["dep-2"]);
    expect(controller.getSnapshot().submitState).toEqual(
      initialDeploymentSubmitState,
    );
  });

  it("keeps form values across connector failures, maps them with describeDeploymentFailure, and retries with current values", async () => {
    const unreachable = new ConnectorUnreachable({ message: "unreachable" });
    const timeout = new ConnectorTimeout({ message: "timed out" });
    const outcomes: Array<Result.Result<{ readonly id: string }, unknown>> = [
      Result.fail(unreachable),
      Result.fail(timeout),
      Result.succeed({ id: "dep-2" }),
    ];
    const requests: DeploymentRequest[] = [];
    const created: string[] = [];
    const controller = createDeploymentForm();
    controller.selectInstanceType("t3.large");
    advanceToStep(controller, "region");
    controller.setRegion("eu-west-1");
    advanceToStep(controller, "review");
    const effects: DeploymentFormSubmitEffects = {
      createDeployment: async (request) => {
        requests.push(request);
        const outcome = outcomes.shift();
        if (outcome === undefined) {
          throw new Error("unexpected submit");
        }
        return outcome;
      },
      onCreated: (id) => {
        created.push(id);
      },
    };

    await controller.submit(effects);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toHaveProperty("region", "eu-west-1");
    let snapshot = controller.getSnapshot();
    expect(snapshot.state.step).toBe("review");
    expect(snapshot.state.region).toBe("eu-west-1");
    expect(snapshot.state.instanceType).toBe("t3.large");
    expect(snapshot.fieldErrors).toEqual([]);
    let view = deploymentFormView(snapshot);
    expect(view.submitting).toBe(false);
    expect(view.submitFailure).toEqual(describeDeploymentFailure(unreachable));
    expect(view.submitFailure?.kind).toBe("unreachable");
    expect(view.submitFailure?.message).toContain("Start the Local connector");
    expect(created).toEqual([]);

    controller.setRegion("us-west-2");
    expect(
      deploymentFormView(controller.getSnapshot()).submitFailure,
    ).toBeUndefined();

    await controller.submit(effects);

    expect(requests).toHaveLength(2);
    expect(requests[1]).toHaveProperty("region", "us-west-2");
    expect(requests[1]?.instanceType).toBe("t3.large");
    snapshot = controller.getSnapshot();
    expect(snapshot.state.region).toBe("us-west-2");
    view = deploymentFormView(snapshot);
    expect(view.submitFailure).toEqual(describeDeploymentFailure(timeout));
    expect(view.submitFailure?.kind).toBe("timeout");
    expect(view.submitFailure?.title).toContain("timed out");
    expect(created).toEqual([]);

    await controller.submit(effects);

    expect(requests).toHaveLength(3);
    expect(requests[2]).toEqual(requests[1]);
    expect(created).toEqual(["dep-2"]);
    snapshot = controller.getSnapshot();
    expect(snapshot.state.region).toBe("us-west-2");
    expect(snapshot.submitState).toEqual(initialDeploymentSubmitState);
    view = deploymentFormView(snapshot);
    expect(view.submitting).toBe(false);
    expect(view.submitFailure).toBeUndefined();
  });

  it("reports an active deployment conflict without navigating and allows retry", async () => {
    const conflict = new ConnectorConflict({
      message: "A deployment is already queued or running",
      kind: "active_operation",
    });
    const outcomes: Array<Result.Result<{ readonly id: string }, unknown>> = [
      Result.fail(conflict),
      Result.succeed({ id: "dep-3" }),
    ];
    const created: string[] = [];
    const controller = createDeploymentForm();
    advanceToStep(controller, "review");
    const effects: DeploymentFormSubmitEffects = {
      createDeployment: async () => {
        const outcome = outcomes.shift();
        if (outcome === undefined) {
          throw new Error("unexpected submit");
        }
        return outcome;
      },
      onCreated: (id) => {
        created.push(id);
      },
    };

    await controller.submit(effects);

    expect(created).toEqual([]);
    const failedView = deploymentFormView(controller.getSnapshot());
    expect(failedView.submitFailure).toEqual(
      describeDeploymentFailure(conflict),
    );
    expect(failedView.submitFailure?.kind).toBe("conflict");
    expect(failedView.submitFailure?.title).toContain("already active");
    expect(failedView.submitFailure?.message).toContain("retry");
    expect(failedView.submitFailure?.message).toContain("preserved");
    expect(controller.getSnapshot().state.step).toBe("review");

    await controller.submit(effects);

    expect(created).toEqual(["dep-3"]);
    expect(controller.getSnapshot().submitState).toEqual(
      initialDeploymentSubmitState,
    );
    expect(
      deploymentFormView(controller.getSnapshot()).submitFailure,
    ).toBeUndefined();
  });

  it.each(thrownCreateDeploymentCases)(
    "maps a createDeployment that %s to an unknown failure and releases the lock",
    async (_label, createDeployment) => {
      const controller = createDeploymentForm();
      advanceToStep(controller, "review");
      const stateBeforeSubmit = controller.getSnapshot().state;
      const created: string[] = [];

      await controller.submit({
        createDeployment,
        onCreated: (id) => {
          created.push(id);
        },
      });

      expect(created).toEqual([]);
      const snapshot = controller.getSnapshot();
      expect(snapshot.state).toEqual(stateBeforeSubmit);
      expect(snapshot.submitState.status).toBe("failed");
      const view = deploymentFormView(snapshot);
      expect(view.submitting).toBe(false);
      expect(view.submitFailure).toEqual(
        describeDeploymentFailure(new Error("boom")),
      );
      expect(view.submitFailure?.kind).toBe("unknown");
      expect(view.submitFailure?.title).toBe(
        "Could not reach the Local connector",
      );
      expect(view.submitFailure?.message).toContain(
        "Check that the Local connector is running, then retry.",
      );
      expect(view.submitFailure?.message).toContain(
        "Your form values have been preserved.",
      );

      await controller.submit({
        createDeployment: async () => Result.succeed({ id: "dep-after-error" }),
        onCreated: (id) => {
          created.push(id);
        },
      });

      expect(created).toEqual(["dep-after-error"]);
      expect(controller.getSnapshot().submitState).toEqual(
        initialDeploymentSubmitState,
      );
      expect(
        deploymentFormView(controller.getSnapshot()).submitFailure,
      ).toBeUndefined();
    },
  );

  it("partitions field and submit errors in deploymentFormView", async () => {
    const controller = createDeploymentForm({
      initialState: withFormState({
        step: "review",
        tlsMode: "auto",
        hostname: "not a hostname",
        dnsMode: "route53",
        hostedZoneId: "bad-zone",
        region: "bad-region",
        instanceType: "not an instance",
      }),
    });
    let calls = 0;
    await controller.submit({
      createDeployment: async () => {
        calls += 1;
        return Result.succeed({ id: "dep-1" });
      },
      onCreated: () => {},
    });
    expect(calls).toBe(0);
    const snapshot = controller.getSnapshot();
    const view = deploymentFormView(snapshot);
    expect(view.hostnameError).toBe(invalidHostnameMessage);
    expect(view.hostedZoneIdError).toBe(invalidHostedZoneIdMessage);
    expect(view.regionError).toBe(invalidRegionMessage);
    expect(view.otherStepErrors).toEqual([
      { field: "instanceType", message: invalidInstanceTypeMessage },
    ]);
    expect(snapshot.fieldErrors).toHaveLength(4);
    expect(view.submitting).toBe(false);
    expect(view.submitFailure?.kind).toBe("validation");
    expect(view.submitFailure?.fieldErrors).toEqual(snapshot.fieldErrors);
    expect(view.state).toBe(snapshot.state);
  });
});

describe("deployment form errors", () => {
  it("describes connector conflicts and timeouts", () => {
    expect(
      describeDeploymentError(
        new ConnectorConflict({ message: "Deployment already active" }),
      ),
    ).toContain("already active");
    expect(
      describeDeploymentError(new ConnectorTimeout({ message: "timed out" })),
    ).toContain("timed out");
    expect(describeDeploymentError(new Error("unexpected"))).toContain(
      "Could not reach",
    );
  });

  it("classifies connector failures with actionable inline guidance", () => {
    const conflict = describeDeploymentFailure(
      new ConnectorConflict({
        message: "Deployment already active",
        kind: "active_operation",
      }),
    );
    expect(conflict.kind).toBe("conflict");
    expect(conflict.title).toContain("already active");
    expect(conflict.message).toContain("Wait for it to finish");
    expect(conflict.message).toContain("retry from this form");
    expect(conflict.message).toContain("preserved");

    const invalid = describeDeploymentFailure(
      new ConnectorInvalidRequest({
        message: "Region is unavailable in this account",
        kind: "validation",
      }),
    );
    expect(invalid.kind).toBe("validation");
    expect(invalid.title).toContain("rejected");
    expect(invalid.message).toContain("Region is unavailable");
    expect(invalid.message).toContain("retry");
    expect(invalid.message).toContain("preserved");

    const unreachable = describeDeploymentFailure(
      new ConnectorUnreachable({ message: "Connector is unreachable" }),
    );
    expect(unreachable.kind).toBe("unreachable");
    expect(unreachable.message).toContain("Start the Local connector");
    expect(unreachable.message).toContain("retry");

    const timeout = describeDeploymentFailure(
      new ConnectorTimeout({ message: "Connector request timed out" }),
    );
    expect(timeout.kind).toBe("timeout");
    expect(timeout.title).toContain("timed out");
    expect(timeout.message).toContain("Retry");
  });

  it("targets the guarded deployment progress route", () => {
    expect(deploymentProgressTarget("deployment-123")).toEqual({
      to: "/deployments/$id",
      params: { id: "deployment-123" },
    });
  });
});
