import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Cause, Exit, Result } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Globe,
  Server,
  ShieldCheck,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import {
  advanceDeploymentForm,
  createDeploymentSubmitter,
  deploymentProgressTarget,
  DeploymentSteps,
  describeDeploymentError,
  fieldErrorFor,
  formatInstanceHourlyPrice,
  formatInstanceMonthlyPrice,
  initialDeploymentFormState,
  initialDeploymentSubmitState,
  InstancePricingNote,
  InstancePresets,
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
  validateDeploymentStepFields,
  type AccessMode,
  type DeploymentFieldError,
  type DeploymentFormField,
  type DeploymentStep,
  type DeploymentSubmitState,
} from "./deployment-form.ts";
import {
  DeploymentSubmitButton,
  DeploymentSubmitFailureAlert,
} from "./DeploymentSubmitFeedback.tsx";
import {
  connectorAwsIdentityAtom,
  createDeploymentAtom,
} from "#/lib/connector.ts";

const stepTitles: Record<DeploymentStep, string> = {
  size: "Size",
  access: "Access",
  region: "Region",
  review: "Review",
};

const secretsParameterPath = "/opencode-bazook/opencode-bazook/secrets.env";

export function DeploymentForm() {
  const navigate = useNavigate();
  const identityResult = useAtomValue(connectorAwsIdentityAtom);
  const refreshIdentity = useAtomRefresh(connectorAwsIdentityAtom);
  const createDeployment = useAtomSet(createDeploymentAtom, {
    mode: "promiseExit",
  });
  const [formState, setFormState] = useState(initialDeploymentFormState);
  const [stepErrors, setStepErrors] = useState<readonly DeploymentFieldError[]>(
    [],
  );
  const [submitState, setSubmitState] = useState<DeploymentSubmitState>(
    initialDeploymentSubmitState,
  );
  const submitter = useMemo(
    () =>
      createDeploymentSubmitter({
        createDeployment: async (request) => {
          const exit = await createDeployment(request);
          if (Exit.isSuccess(exit)) {
            return Result.succeed(exit.value);
          }
          return Result.fail(Cause.squash(exit.cause));
        },
        onChange: setSubmitState,
        onCreated: (id) => {
          void navigate(deploymentProgressTarget(id));
        },
        onValidationFailure: setStepErrors,
      }),
    [createDeployment, navigate],
  );
  const submitting = submitState.status === "submitting";
  const submitFailure =
    submitState.status === "failed" ? submitState.failure : undefined;

  const identity = AsyncResult.isSuccess(identityResult)
    ? identityResult.value
    : undefined;
  const identityFailure = AsyncResult.isFailure(identityResult)
    ? identityResult
    : undefined;
  const currentStepIndex = DeploymentSteps.indexOf(formState.step);
  const selectedInstancePreset = resolveInstancePreset(formState.instanceType);
  const accessSummary = summarizeDeploymentAccess(formState);
  const regionSummary = summarizeDeploymentRegion(
    formState,
    identity?.defaultRegion,
  );
  const hostnameError = fieldErrorFor(stepErrors, "hostname");
  const hostedZoneIdError = fieldErrorFor(stepErrors, "hostedZoneId");
  const regionError = fieldErrorFor(stepErrors, "region");
  const otherStepErrors = stepErrors.filter(
    (error) =>
      error.field !== "hostname" &&
      error.field !== "hostedZoneId" &&
      error.field !== "region",
  );

  const clearFieldError = (field: DeploymentFormField) => {
    setStepErrors((current) =>
      current.filter((error) => error.field !== field),
    );
  };

  const handleSelectInstanceType = (instanceType: string) => {
    setStepErrors([]);
    setFormState((current) => selectInstanceType(current, instanceType));
  };

  const handleSelectAccessMode = (accessMode: AccessMode) => {
    setStepErrors([]);
    setFormState((current) => selectAccessMode(current, accessMode));
  };

  const handleHostnameChange = (hostname: string) => {
    clearFieldError("hostname");
    setFormState((current) => setAccessHostname(current, hostname));
  };

  const handleDnsModeChange = (dnsMode: "manual" | "route53") => {
    setStepErrors([]);
    setFormState((current) => setAccessDnsMode(current, dnsMode));
  };

  const handleHostedZoneIdChange = (hostedZoneId: string) => {
    clearFieldError("hostedZoneId");
    setFormState((current) => setAccessHostedZoneId(current, hostedZoneId));
  };

  const handleRegionChange = (region: string) => {
    clearFieldError("region");
    setFormState((current) => setDeploymentRegion(current, region));
  };

  const handleUseDefaultRegion = () => {
    clearFieldError("region");
    setFormState((current) => setDeploymentRegion(current, ""));
  };

  const handleNext = () => {
    const validation = validateDeploymentStepFields(formState);
    if (Result.isFailure(validation)) {
      setStepErrors(validation.failure);
      return;
    }
    const advanced = advanceDeploymentForm(formState);
    if (Result.isFailure(advanced)) {
      const field: DeploymentFormField =
        formState.step === "size"
          ? "instanceType"
          : formState.step === "region"
            ? "region"
            : "hostname";
      setStepErrors([{ field, message: advanced.failure }]);
      return;
    }
    setStepErrors([]);
    setFormState(advanced.success);
  };

  const handleBack = () => {
    submitter.reset();
    setStepErrors([]);
    setFormState((current) => retreatDeploymentForm(current));
  };

  const handleSubmit = () => {
    void submitter.submit(formState);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
            Deployment
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Deploy OpenCode
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            Configure one AWS deployment through the Local connector.
          </p>
        </div>
      </div>

      <Card size="sm" className="bg-card/85">
        <CardHeader>
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-md bg-muted">
              <ShieldCheck className="size-3.5" aria-hidden="true" />
            </span>
            <div>
              <CardTitle>Target AWS account</CardTitle>
              <CardDescription>
                Resolved by the Local connector from your AWS identity.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {identity !== undefined ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Account</dt>
                <dd className="mt-0.5 font-mono text-[13px]">
                  {identity.account}
                </dd>
              </div>
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">
                  Account default region
                </dt>
                <dd className="mt-0.5 font-mono text-[13px]">
                  {identity.defaultRegion}
                </dd>
              </div>
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Profile</dt>
                <dd className="mt-0.5 truncate font-mono text-[13px]">
                  {identity.profile ?? "default"}
                </dd>
              </div>
            </dl>
          ) : identityFailure !== undefined ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load AWS identity</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>
                  {describeDeploymentError(Cause.squash(identityFailure.cause))}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={refreshIdentity}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" aria-label="Loading AWS identity" />
              <span>Loading AWS identity…</span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="bg-card/85">
        <CardHeader className="gap-3">
          <ol
            className="grid gap-2 sm:grid-cols-4"
            aria-label="Deployment steps"
          >
            {DeploymentSteps.map((step, index) => {
              const isCurrent = step === formState.step;
              const isComplete = index < currentStepIndex;
              return (
                <li
                  key={step}
                  aria-current={isCurrent ? "step" : undefined}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                    isCurrent
                      ? "border-foreground/25 bg-muted text-foreground"
                      : "bg-background/60 text-muted-foreground"
                  }`}
                >
                  <span
                    className={`flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                      isCurrent
                        ? "bg-primary text-primary-foreground"
                        : isComplete
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                          : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="font-medium">{stepTitles[step]}</span>
                </li>
              );
            })}
          </ol>
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          {formState.step === "size" && (
            <section className="space-y-4" aria-labelledby="size-step-title">
              <div>
                <h2 id="size-step-title" className="text-base font-medium">
                  Instance size
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose an x86_64 preset. Every preset uses a fixed 80 GiB root
                  disk.
                </p>
              </div>
              <fieldset
                aria-describedby="size-pricing-note"
                className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-3"
              >
                <legend className="sr-only">Instance size presets</legend>
                {InstancePresets.map((preset) => {
                  const isSelected =
                    preset.instanceType === selectedInstancePreset.instanceType;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() =>
                        handleSelectInstanceType(preset.instanceType)
                      }
                      className="flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-[border-color,box-shadow,background-color] outline-none hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40 aria-pressed:ring-2 aria-pressed:ring-primary/20"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="font-medium">{preset.name}</p>
                            {isSelected && (
                              <Check
                                className="size-3.5 text-primary"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                          <p className="mt-0.5 font-mono text-sm text-muted-foreground">
                            {preset.instanceType}
                          </p>
                        </div>
                        {preset.recommended && (
                          <Badge variant="secondary" className="shrink-0">
                            Default · Recommended
                          </Badge>
                        )}
                      </div>
                      <p className="font-mono text-xs text-foreground/90">
                        {preset.vcpu} vCPU · {preset.memoryGiB} GiB RAM ·{" "}
                        {preset.diskGiB} GiB fixed disk
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {preset.rationale}
                      </p>
                      <div className="mt-auto space-y-1">
                        <p className="font-mono text-xs font-medium">
                          {formatInstanceHourlyPrice(preset)} ·{" "}
                          {formatInstanceMonthlyPrice(preset)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Approximate us-east-1 · Linux on-demand
                        </p>
                      </div>
                    </button>
                  );
                })}
              </fieldset>
              <p
                id="size-pricing-note"
                className="text-xs text-muted-foreground"
              >
                {InstancePricingNote}
              </p>
            </section>
          )}

          {formState.step === "access" && (
            <section className="space-y-4" aria-labelledby="access-step-title">
              <div>
                <h2 id="access-step-title" className="text-base font-medium">
                  Access
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose how Caddy exposes OpenCode. Caddy HTTP uses the
                  instance public IP; Caddy Domain serves HTTPS for a hostname
                  you control.
                </p>
              </div>
              <fieldset
                className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2"
                aria-label="Access mode"
              >
                <legend className="sr-only">Access mode</legend>
                <button
                  type="button"
                  aria-pressed={formState.tlsMode === "http"}
                  onClick={() => handleSelectAccessMode("http")}
                  className="flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-[border-color,box-shadow,background-color] outline-none hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40 aria-pressed:ring-2 aria-pressed:ring-primary/20"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <span className="flex size-9 items-center justify-center rounded-lg border bg-card">
                        <Server className="size-4" aria-hidden="true" />
                      </span>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <p className="font-medium">Caddy HTTP</p>
                          {formState.tlsMode === "http" && (
                            <Check
                              className="size-3.5 text-primary"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="font-mono text-xs text-muted-foreground">
                          exposure=caddy · tlsMode=http
                        </p>
                      </div>
                    </div>
                    <Badge variant="secondary" className="shrink-0">
                      Default
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Plain HTTP on port 80 using the instance public IP. No
                    hostname or DNS setup required.
                  </p>
                </button>
                <button
                  type="button"
                  aria-pressed={formState.tlsMode === "auto"}
                  onClick={() => handleSelectAccessMode("domain")}
                  className="flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-[border-color,box-shadow,background-color] outline-none hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40 aria-pressed:ring-2 aria-pressed:ring-primary/20"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex size-9 items-center justify-center rounded-lg border bg-card">
                      <Globe className="size-4" aria-hidden="true" />
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="font-medium">Caddy Domain</p>
                        {formState.tlsMode === "auto" && (
                          <Check
                            className="size-3.5 text-primary"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">
                        exposure=caddy · tlsMode=auto
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Automatic HTTPS for a hostname you control, with manual DNS
                    or an existing Route 53 hosted zone.
                  </p>
                </button>
              </fieldset>

              {formState.tlsMode === "auto" && (
                <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="access-hostname">Hostname</Label>
                    <Input
                      id="access-hostname"
                      value={formState.hostname}
                      onChange={(event) =>
                        handleHostnameChange(event.target.value)
                      }
                      placeholder="opencode.example.com"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={hostnameError !== undefined}
                      aria-describedby={
                        hostnameError !== undefined
                          ? "access-hostname-error"
                          : "access-hostname-help"
                      }
                    />
                    {hostnameError !== undefined ? (
                      <p
                        id="access-hostname-error"
                        className="text-xs text-destructive"
                      >
                        {hostnameError}
                      </p>
                    ) : (
                      <p
                        id="access-hostname-help"
                        className="text-xs text-muted-foreground"
                      >
                        Bare lowercase domain name without a scheme or path, for
                        example opencode.example.com. Caddy serves it over
                        HTTPS.
                      </p>
                    )}
                  </div>

                  <fieldset
                    className="m-0 space-y-2 border-0 p-0"
                    aria-label="DNS mode"
                  >
                    <legend className="text-sm font-medium">DNS</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        aria-pressed={formState.dnsMode === "manual"}
                        onClick={() => handleDnsModeChange("manual")}
                        className="rounded-lg border bg-card p-3 text-left transition-colors outline-none hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium">
                            Manual DNS
                          </span>
                          {formState.dnsMode === "manual" && (
                            <Badge variant="secondary">Default</Badge>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Create the DNS record pointing at the instance
                          yourself after deployment.
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-pressed={formState.dnsMode === "route53"}
                        onClick={() => handleDnsModeChange("route53")}
                        className="rounded-lg border bg-card p-3 text-left transition-colors outline-none hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40"
                      >
                        <span className="text-sm font-medium">Route 53</span>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Create the hostname record automatically in an
                          existing AWS Route 53 hosted zone.
                        </p>
                      </button>
                    </div>
                  </fieldset>

                  {formState.dnsMode === "route53" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="access-hosted-zone-id">
                        Route 53 hosted zone ID
                      </Label>
                      <Input
                        id="access-hosted-zone-id"
                        value={formState.hostedZoneId}
                        onChange={(event) =>
                          handleHostedZoneIdChange(event.target.value)
                        }
                        placeholder="Z1234567890ABC"
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={hostedZoneIdError !== undefined}
                        aria-describedby={
                          hostedZoneIdError !== undefined
                            ? "access-hosted-zone-id-error"
                            : "access-hosted-zone-id-help"
                        }
                      />
                      {hostedZoneIdError !== undefined ? (
                        <p
                          id="access-hosted-zone-id-error"
                          className="text-xs text-destructive"
                        >
                          {hostedZoneIdError}
                        </p>
                      ) : (
                        <p
                          id="access-hosted-zone-id-help"
                          className="text-xs text-muted-foreground"
                        >
                          Existing hosted zone ID for the hostname, for example
                          Z1234567890ABC.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {formState.step === "region" && (
            <section className="space-y-4" aria-labelledby="region-step-title">
              <div>
                <h2 id="region-step-title" className="text-base font-medium">
                  Region
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Use the AWS account default region or enter an explicit
                  deployment region override.
                </p>
              </div>
              <div className="rounded-lg border bg-muted/25 p-4">
                {identity !== undefined ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        Account default region
                      </p>
                      <p className="mt-0.5 font-mono text-base font-medium">
                        {identity.defaultRegion}
                      </p>
                    </div>
                    <Badge
                      variant={
                        regionSummary.mode === "default"
                          ? "secondary"
                          : "outline"
                      }
                    >
                      {regionSummary.mode === "default"
                        ? "In use"
                        : "Overridden"}
                    </Badge>
                  </div>
                ) : identityFailure !== undefined ? (
                  <Alert variant="destructive">
                    <AlertTitle>Could not load the account region</AlertTitle>
                    <AlertDescription className="flex flex-wrap items-center gap-2">
                      <span>
                        {describeDeploymentError(
                          Cause.squash(identityFailure.cause),
                        )}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={refreshIdentity}
                      >
                        Retry
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner
                      className="size-4"
                      aria-label="Loading account default region"
                    />
                    <span>Loading account default region…</span>
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="region-override">
                  Explicit region override (optional)
                </Label>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    id="region-override"
                    value={formState.region}
                    onChange={(event) => handleRegionChange(event.target.value)}
                    placeholder={
                      identity !== undefined
                        ? `Use default (${identity.defaultRegion})`
                        : "Leave blank to use account default"
                    }
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={regionError !== undefined}
                    aria-describedby={
                      regionError !== undefined
                        ? "region-override-error"
                        : "region-override-help"
                    }
                  />
                  {formState.region.trim() !== "" && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleUseDefaultRegion}
                    >
                      Use account default
                    </Button>
                  )}
                </div>
                {regionError !== undefined ? (
                  <p
                    id="region-override-error"
                    className="text-xs text-destructive"
                  >
                    {regionError}
                  </p>
                ) : (
                  <p
                    id="region-override-help"
                    className="text-xs text-muted-foreground"
                  >
                    {identity !== undefined
                      ? `Leave blank to use the account default (${identity.defaultRegion}), or enter an AWS region code such as eu-west-1.`
                      : "Leave blank to use the account default, or enter an AWS region code such as us-east-1."}
                  </p>
                )}
              </div>
            </section>
          )}

          {formState.step === "review" && (
            <section className="space-y-4" aria-labelledby="review-step-title">
              <div>
                <h2 id="review-step-title" className="text-base font-medium">
                  Review and deploy
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Confirm these settings before starting the deployment.
                </p>
              </div>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">
                    Instance size
                  </dt>
                  <dd className="mt-0.5">
                    {selectedInstancePreset.name} ·{" "}
                    <span className="font-mono text-[13px]">
                      {formState.instanceType}
                    </span>
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Access</dt>
                  <dd className="mt-0.5 space-y-1">
                    <p>{accessSummary.heading}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      exposure={accessSummary.exposure} · tlsMode=
                      {accessSummary.tlsMode}
                    </p>
                    {accessSummary.hostname !== undefined && (
                      <p className="font-mono text-xs">
                        {accessSummary.hostname}
                      </p>
                    )}
                    {accessSummary.dnsMode !== undefined && (
                      <p className="text-xs text-muted-foreground">
                        DNS:{" "}
                        {accessSummary.dnsMode === "route53"
                          ? "Route 53"
                          : "Manual"}
                        {accessSummary.hostedZoneId !== undefined
                          ? ` · ${accessSummary.hostedZoneId}`
                          : ""}
                      </p>
                    )}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Region</dt>
                  <dd className="mt-0.5 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p>{regionSummary.heading}</p>
                      {regionSummary.region !== undefined && (
                        <p className="font-mono text-[13px]">
                          {regionSummary.region}
                        </p>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {regionSummary.mode === "default"
                        ? "Region omitted from the deployment request"
                        : "Sent as an explicit region override"}
                    </p>
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Stack</dt>
                  <dd className="mt-0.5 font-mono text-[13px]">
                    OpenCodeBazook
                  </dd>
                </div>
              </dl>
              <div className="rounded-lg border border-dashed bg-background/60 p-3 text-sm text-muted-foreground">
                The OpenCode password is always auto-generated on first boot and
                stored in the Secrets Parameter at{" "}
                <code className="font-mono text-[12px] text-foreground">
                  {secretsParameterPath}
                </code>
                . No password is sent in the deployment request.
              </div>
              {identityFailure !== undefined && (
                <Alert variant="destructive">
                  <AlertTitle>Account identity unavailable</AlertTitle>
                  <AlertDescription>
                    Retry loading the AWS identity before deploying.
                  </AlertDescription>
                </Alert>
              )}
              {submitFailure !== undefined && (
                <DeploymentSubmitFailureAlert failure={submitFailure} />
              )}
            </section>
          )}

          {formState.step !== "review" && otherStepErrors.length > 0 && (
            <Alert variant="destructive">
              <AlertTitle>Check this step</AlertTitle>
              <AlertDescription>
                {otherStepErrors.map((error) => error.message).join(" ")}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={handleBack}
              disabled={formState.step === "size" || submitting}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </Button>
            {formState.step === "review" ? (
              <DeploymentSubmitButton
                submitting={submitting}
                disabled={identity === undefined}
                onDeploy={handleSubmit}
              />
            ) : (
              <Button type="button" onClick={handleNext}>
                Next
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
