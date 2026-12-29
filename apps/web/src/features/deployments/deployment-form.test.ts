import { describe, expect, it } from "vitest";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorTimeout,
  ConnectorUnreachable,
} from "@opencode-bazook/client-runtime";
import { Result } from "effect";
import {
  AccessModes,
  accessModeOf,
  advanceDeploymentForm,
  buildDeploymentRequest,
  createDeploymentSubmitter,
  DefaultInstancePreset,
  DefaultInstanceType,
  deploymentProgressTarget,
  DeploymentSteps,
  describeDeploymentError,
  describeDeploymentFailure,
  fieldErrorFor,
  formatInstanceHourlyPrice,
  formatInstanceMonthlyPrice,
  initialDeploymentFormState,
  initialDeploymentSubmitState,
  InstancePricingNote,
  InstancePresets,
  nextDeploymentStep,
  previousDeploymentStep,
  resolveInstancePreset,
  retreatDeploymentForm,
  selectAccessMode,
  selectInstanceType,
  setAccessDnsMode,
  setAccessHostedZoneId,
  setAccessHostname,
  setDeploymentRegion,
  summarizeDeploymentAccess,
  summarizeDeploymentRegion,
  validateDeploymentRequestForSubmit,
  validateDeploymentStep,
  validateDeploymentStepFields,
  validateRegionFields,
  type DeploymentFieldError,
  type DeploymentFormState,
  type DeploymentSubmitState,
} from "./deployment-form.ts";

const expectSuccess = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isFailure(result)) {
    throw new Error(
      "Expected success, received failure: " + String(result.failure),
    );
  }
  return result.success;
};

const expectFailure = <A, E>(result: Result.Result<A, E>): E => {
  if (Result.isSuccess(result)) {
    throw new Error("Expected failure, received success");
  }
  return result.failure;
};

describe("deployment form request building", () => {
  it("builds the default credential-free Caddy HTTP request", () => {
    const request = expectSuccess(
      buildDeploymentRequest(initialDeploymentFormState),
    );

    expect(request).toEqual({
      stackId: "OpenCodeBazook",
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "http",
    });
    expect(DefaultInstanceType).toBe("t3.medium");
    for (const forbidden of [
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

  it("rejects invalid instance types and regions", () => {
    const invalidSize: DeploymentFormState = {
      ...initialDeploymentFormState,
      instanceType: "not an instance",
    };
    expect(expectFailure(buildDeploymentRequest(invalidSize))).toContain(
      "instanceType",
    );
    expect(
      expectFailure(validateDeploymentStep(invalidSize, "size")),
    ).toContain("instanceType");
    const sizeFieldErrors = expectFailure(
      validateDeploymentStepFields(invalidSize, "size"),
    );
    expect(fieldErrorFor(sizeFieldErrors, "instanceType")).toContain(
      "instanceType",
    );

    const invalidRegion: DeploymentFormState = {
      ...initialDeploymentFormState,
      region: "not-a-region",
    };
    expect(expectFailure(buildDeploymentRequest(invalidRegion))).toContain(
      "region",
    );
    expect(
      expectFailure(validateDeploymentStep(invalidRegion, "region")),
    ).toContain("region");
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

  it("selects a preset that drives the review summary and submitted instanceType", () => {
    const large = resolveInstancePreset("t3.large");
    const selected = selectInstanceType(
      initialDeploymentFormState,
      large.instanceType,
    );

    expect(resolveInstancePreset(selected.instanceType).name).toBe("Large");
    expect(
      Result.isSuccess(validateDeploymentStep({ ...selected, step: "review" })),
    ).toBe(true);
    expect(
      expectSuccess(buildDeploymentRequest({ ...selected, step: "review" }))
        .instanceType,
    ).toBe("t3.large");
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

const withFormState = (
  changes: Partial<DeploymentFormState>,
): DeploymentFormState => ({
  ...initialDeploymentFormState,
  ...changes,
});

describe("deployment form validation", () => {
  it("accepts the default state for every step", () => {
    for (const step of DeploymentSteps) {
      expect(
        Result.isSuccess(
          validateDeploymentStep(initialDeploymentFormState, step),
        ),
      ).toBe(true);
    }
  });
});

describe("access step", () => {
  it("offers Caddy HTTP and Caddy Domain with manual DNS as the domain default", () => {
    expect(AccessModes).toEqual(["http", "domain"]);
    expect(initialDeploymentFormState.exposure).toBe("caddy");
    expect(initialDeploymentFormState.tlsMode).toBe("http");
    expect(initialDeploymentFormState.dnsMode).toBe("manual");
    expect(accessModeOf(initialDeploymentFormState)).toBe("http");

    const domain = selectAccessMode(initialDeploymentFormState, "domain");
    expect(accessModeOf(domain)).toBe("domain");
    expect(domain.exposure).toBe("caddy");
    expect(domain.tlsMode).toBe("auto");
    expect(domain.dnsMode).toBe("manual");

    const http = selectAccessMode(domain, "http");
    expect(accessModeOf(http)).toBe("http");
    expect(http.tlsMode).toBe("http");
  });

  it("requires a valid hostname for Caddy Domain with field-level guidance", () => {
    const missingHostname = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: "   ",
    });
    const missingErrors = expectFailure(
      validateDeploymentStepFields(missingHostname, "access"),
    );
    expect(missingErrors.some((error) => error.field === "hostname")).toBe(
      true,
    );
    expect(fieldErrorFor(missingErrors, "hostname")).toContain("hostname");
    expect(expectFailure(validateDeploymentStep(missingHostname))).toContain(
      "hostname",
    );
    expect(expectFailure(advanceDeploymentForm(missingHostname))).toContain(
      "hostname",
    );
    expect(expectFailure(buildDeploymentRequest(missingHostname))).toContain(
      "hostname",
    );

    const invalidHostname = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: "https://opencode.example.com",
    });
    const invalidErrors = expectFailure(
      validateDeploymentStepFields(invalidHostname, "access"),
    );
    expect(fieldErrorFor(invalidErrors, "hostname")).toContain("bare");
    expect(
      expectFailure(validateDeploymentStep(invalidHostname, "review")),
    ).toContain("hostname");
  });

  it("maps Caddy Domain with manual DNS and omits any hosted zone ID", () => {
    const domain = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: " opencode.example.com ",
      dnsMode: "manual",
      hostedZoneId: "Z1234567890ABC",
    });

    expect(
      Result.isSuccess(validateDeploymentStepFields(domain, "access")),
    ).toBe(true);
    const request = expectSuccess(buildDeploymentRequest(domain));
    expect(request).toEqual({
      stackId: "OpenCodeBazook",
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });
    expect(request).not.toHaveProperty("hostedZoneId");
  });

  it("requires a Route 53 hosted zone ID when Route 53 DNS is selected", () => {
    const missingZone = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: " ",
    });
    const missingErrors = expectFailure(
      validateDeploymentStepFields(missingZone, "access"),
    );
    expect(fieldErrorFor(missingErrors, "hostedZoneId")).toContain(
      "Route 53 hosted zone ID",
    );
    expect(expectFailure(validateDeploymentStep(missingZone))).toContain(
      "hostedZoneId",
    );
    expect(
      expectFailure(validateDeploymentStep(missingZone, "review")),
    ).toContain("hostedZoneId");
    expect(expectFailure(advanceDeploymentForm(missingZone))).toContain(
      "hostedZoneId",
    );
    expect(expectFailure(buildDeploymentRequest(missingZone))).toContain(
      "hostedZoneId",
    );

    const invalidZone = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "not-a-zone",
    });
    const invalidErrors = expectFailure(
      validateDeploymentStepFields(invalidZone, "access"),
    );
    expect(fieldErrorFor(invalidErrors, "hostedZoneId")).toContain(
      "Z1234567890ABC",
    );
    expect(expectFailure(buildDeploymentRequest(invalidZone))).toContain(
      "hostedZoneId",
    );

    const route53 = withFormState({
      step: "access",
      tlsMode: "auto",
      hostname: " opencode.example.com ",
      dnsMode: "route53",
      hostedZoneId: " Z1234567890ABC ",
    });
    expect(
      Result.isSuccess(validateDeploymentStepFields(route53, "access")),
    ).toBe(true);
    expect(expectSuccess(buildDeploymentRequest(route53))).toEqual({
      stackId: "OpenCodeBazook",
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });

  it("ignores domain-only fields and accepts Caddy HTTP state updates", () => {
    const domain = selectAccessMode(initialDeploymentFormState, "domain");
    const configured = setAccessHostedZoneId(
      setAccessDnsMode(
        setAccessHostname(domain, "opencode.example.com"),
        "route53",
      ),
      "Z1234567890ABC",
    );
    const http = selectAccessMode(configured, "http");

    expect(Result.isSuccess(validateDeploymentStepFields(http, "access"))).toBe(
      true,
    );
    expect(expectSuccess(buildDeploymentRequest(http))).toEqual({
      stackId: "OpenCodeBazook",
      instanceType: DefaultInstanceType,
      exposure: "caddy",
      tlsMode: "http",
    });
  });

  it("summarizes access for review with conditional DNS details", () => {
    expect(summarizeDeploymentAccess(initialDeploymentFormState)).toEqual({
      mode: "http",
      heading: "Caddy HTTP",
      exposure: "caddy",
      tlsMode: "http",
    });

    const manual = withFormState({
      tlsMode: "auto",
      hostname: " opencode.example.com ",
      dnsMode: "manual",
      hostedZoneId: "Z1234567890ABC",
    });
    expect(summarizeDeploymentAccess(manual)).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "manual",
    });

    const route53 = withFormState({
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: " Z1234567890ABC ",
    });
    expect(summarizeDeploymentAccess(route53)).toEqual({
      mode: "domain",
      heading: "Caddy Domain",
      exposure: "caddy",
      tlsMode: "auto",
      hostname: "opencode.example.com",
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
  });
});

describe("region step", () => {
  it("uses the account default and omits region for a blank selection", () => {
    const defaultRegion = withFormState({
      step: "region",
      region: "   ",
    });
    expect(
      Result.isSuccess(validateDeploymentStepFields(defaultRegion, "region")),
    ).toBe(true);
    const request = expectSuccess(buildDeploymentRequest(defaultRegion));
    expect(request).not.toHaveProperty("region");
    expect(summarizeDeploymentRegion(defaultRegion, "us-east-1")).toEqual({
      mode: "default",
      heading: "Account default",
      region: "us-east-1",
    });
  });

  it("accepts an explicit region override and sends it trimmed", () => {
    const overridden = setDeploymentRegion(
      withFormState({ step: "region" }),
      " eu-west-1 ",
    );
    expect(
      Result.isSuccess(validateDeploymentStepFields(overridden, "region")),
    ).toBe(true);
    expect(expectSuccess(buildDeploymentRequest(overridden)).region).toBe(
      "eu-west-1",
    );
    expect(summarizeDeploymentRegion(overridden, "us-east-1")).toEqual({
      mode: "override",
      heading: "Explicit override",
      region: "eu-west-1",
    });
  });

  it("blocks invalid explicit regions with field-level guidance", () => {
    const invalidRegion = withFormState({
      step: "region",
      region: "not-a-region",
    });
    const errors = expectFailure(
      validateDeploymentStepFields(invalidRegion, "region"),
    );
    expect(fieldErrorFor(errors, "region")).toContain("us-east-1");
    expect(
      fieldErrorFor(validateRegionFields(invalidRegion), "region"),
    ).toContain("us-east-1");
    expect(expectFailure(validateDeploymentStep(invalidRegion))).toContain(
      "region",
    );
    expect(expectFailure(advanceDeploymentForm(invalidRegion))).toContain(
      "region",
    );
    expect(expectFailure(buildDeploymentRequest(invalidRegion))).toContain(
      "region",
    );
    const reviewErrors = expectFailure(
      validateDeploymentStepFields(
        { ...invalidRegion, step: "review" },
        "review",
      ),
    );
    expect(fieldErrorFor(reviewErrors, "region")).toContain("us-east-1");
  });
});

describe("deployment form navigation", () => {
  it("moves forward through Size → Access → Region → Review", () => {
    const afterSize = expectSuccess(
      advanceDeploymentForm(initialDeploymentFormState),
    );
    expect(afterSize.step).toBe("access");

    const afterAccess = expectSuccess(advanceDeploymentForm(afterSize));
    expect(afterAccess.step).toBe("region");

    const afterRegion = expectSuccess(advanceDeploymentForm(afterAccess));
    expect(afterRegion.step).toBe("review");

    expect(expectSuccess(advanceDeploymentForm(afterRegion)).step).toBe(
      "review",
    );
    expect(nextDeploymentStep("review")).toBeUndefined();
  });

  it("moves backward and preserves form values", () => {
    const reviewState: DeploymentFormState = {
      ...initialDeploymentFormState,
      step: "review",
    };
    const regionState = retreatDeploymentForm(reviewState);
    expect(regionState.step).toBe("region");
    expect(regionState.instanceType).toBe(DefaultInstanceType);
    expect(regionState.exposure).toBe("caddy");
    expect(regionState.tlsMode).toBe("http");

    const accessState = retreatDeploymentForm(regionState);
    expect(accessState.step).toBe("access");
    const sizeState = retreatDeploymentForm(accessState);
    expect(sizeState.step).toBe("size");
    expect(retreatDeploymentForm(sizeState).step).toBe("size");
    expect(previousDeploymentStep("size")).toBeUndefined();
  });

  it("blocks progression when the current step is invalid", () => {
    const invalidRegion: DeploymentFormState = {
      ...initialDeploymentFormState,
      step: "region",
      region: "bad region",
    };
    const failure = expectFailure(advanceDeploymentForm(invalidRegion));
    expect(failure).toContain("region");
  });

  it("targets the guarded deployment progress route", () => {
    expect(deploymentProgressTarget("deployment-123")).toEqual({
      to: "/deployments/$id",
      params: { id: "deployment-123" },
    });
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
        kind: "active_deployment",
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
});

const deferred = <A>() => {
  let resolve: (value: A) => void = () => {};
  const promise = new Promise<A>((settleResolve) => {
    resolve = settleResolve;
  });
  return { promise, resolve };
};

const reviewFormState: DeploymentFormState = {
  ...initialDeploymentFormState,
  step: "review",
  tlsMode: "auto",
  hostname: "opencode.example.com",
  instanceType: "t3.large",
  region: "eu-west-1",
};

describe("deployment submission", () => {
  it("prevents duplicate create requests while one is in flight", async () => {
    const pending = deferred<Result.Result<{ readonly id: string }, unknown>>();
    const states: DeploymentSubmitState[] = [];
    const created: string[] = [];
    let calls = 0;
    const submitter = createDeploymentSubmitter({
      createDeployment: () => {
        calls += 1;
        return pending.promise;
      },
      onChange: (state) => states.push(state),
      onCreated: (id) => created.push(id),
    });

    const first = submitter.submit(reviewFormState);
    const second = submitter.submit(reviewFormState);

    expect(calls).toBe(1);
    expect(submitter.isSubmitting()).toBe(true);
    expect(created).toEqual([]);
    expect(states).toEqual([{ status: "submitting" }]);

    pending.resolve(Result.succeed({ id: "dep-1" }));
    await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(created).toEqual(["dep-1"]);
    expect(submitter.isSubmitting()).toBe(false);
    expect(submitter.getState()).toEqual(initialDeploymentSubmitState);
  });

  it("keeps form state after connector failures and retries from it", async () => {
    const outcomes = [
      Result.fail(new ConnectorUnreachable({ message: "unreachable" })),
      Result.fail(new ConnectorTimeout({ message: "timed out" })),
      Result.succeed({ id: "dep-2" }),
    ];
    const seenRequests: unknown[] = [];
    const states: DeploymentSubmitState[] = [];
    const created: string[] = [];
    const submitter = createDeploymentSubmitter({
      createDeployment: async (request) => {
        seenRequests.push(request);
        const next = outcomes.shift();
        if (next === undefined) {
          throw new Error("unexpected submit");
        }
        return next;
      },
      onChange: (state) => states.push(state),
      onCreated: (id) => created.push(id),
    });
    const formSnapshot = { ...reviewFormState };

    await submitter.submit(reviewFormState);
    expect(seenRequests).toHaveLength(1);
    expect(reviewFormState).toEqual(formSnapshot);
    expect(submitter.getState().status).toBe("failed");
    const firstFailure = submitter.getState();
    if (firstFailure.status === "failed") {
      expect(firstFailure.failure.kind).toBe("unreachable");
      expect(firstFailure.failure.message).toContain(
        "Start the Local connector",
      );
    } else {
      throw new Error("expected failure state");
    }

    await submitter.submit(reviewFormState);
    expect(seenRequests).toHaveLength(2);
    const secondFailure = submitter.getState();
    if (secondFailure.status === "failed") {
      expect(secondFailure.failure.kind).toBe("timeout");
      expect(secondFailure.failure.title).toContain("timed out");
    } else {
      throw new Error("expected failure state");
    }

    await submitter.submit(reviewFormState);
    expect(seenRequests).toHaveLength(3);
    expect(seenRequests[0]).toEqual(seenRequests[2]);
    expect(created).toEqual(["dep-2"]);
    expect(states.at(-1)).toEqual(initialDeploymentSubmitState);
    expect(reviewFormState).toEqual(formSnapshot);
  });

  it("reports an active deployment conflict without navigating and allows retry", async () => {
    const outcomes = [
      Result.fail(
        new ConnectorConflict({
          message: "A deployment is already queued or running",
          kind: "active_deployment",
        }),
      ),
      Result.succeed({ id: "dep-3" }),
    ];
    const created: string[] = [];
    const submitter = createDeploymentSubmitter({
      createDeployment: async () => {
        const next = outcomes.shift();
        if (next === undefined) {
          throw new Error("unexpected submit");
        }
        return next;
      },
      onChange: () => {},
      onCreated: (id) => created.push(id),
    });

    await submitter.submit(reviewFormState);
    expect(created).toEqual([]);
    const failed = submitter.getState();
    if (failed.status !== "failed") {
      throw new Error("expected failure state");
    }
    expect(failed.failure.kind).toBe("conflict");
    expect(failed.failure.title).toContain("already active");
    expect(failed.failure.message).toContain("retry");

    await submitter.submit(reviewFormState);
    expect(created).toEqual(["dep-3"]);
    expect(submitter.getState()).toEqual(initialDeploymentSubmitState);
  });

  it("reports local validation failures inline without calling the connector", async () => {
    const invalidState: DeploymentFormState = {
      ...reviewFormState,
      hostname: "Invalid Hostname",
    };
    const validationFailures: Array<readonly DeploymentFieldError[]> = [];
    const created: string[] = [];
    let calls = 0;
    const submitter = createDeploymentSubmitter({
      createDeployment: async () => {
        calls += 1;
        return Result.succeed({ id: "dep-4" });
      },
      onChange: () => {},
      onCreated: (id) => created.push(id),
      onValidationFailure: (errors) => validationFailures.push(errors),
    });

    await submitter.submit(invalidState);
    expect(calls).toBe(0);
    expect(created).toEqual([]);
    expect(validationFailures).toHaveLength(1);
    expect(
      validationFailures[0]?.some((error) => error.field === "hostname"),
    ).toBe(true);
    const failed = submitter.getState();
    if (failed.status !== "failed") {
      throw new Error("expected failure state");
    }
    expect(failed.failure.kind).toBe("validation");
    expect(failed.failure.title).toContain("Check deployment settings");
    expect(failed.failure.message).toContain("preserved");
    expect(
      failed.failure.fieldErrors?.some((error) => error.field === "hostname"),
    ).toBe(true);

    await submitter.submit({
      ...invalidState,
      hostname: "opencode.example.com",
    });
    expect(calls).toBe(1);
    expect(created).toEqual(["dep-4"]);
  });

  it("returns field errors from the final submit validation", () => {
    const validation = validateDeploymentRequestForSubmit(reviewFormState);
    expect(Result.isSuccess(validation)).toBe(true);

    const invalid = validateDeploymentRequestForSubmit({
      ...reviewFormState,
      instanceType: "not an instance",
    });
    if (Result.isSuccess(invalid)) {
      throw new Error("expected validation failure");
    }
    expect(
      invalid.failure.some((error) => error.field === "instanceType"),
    ).toBe(true);
  });
});
