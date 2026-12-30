import { ConnectorConflict } from "@opencode-bazook/client-runtime/connector/failure";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DeploymentSubmitButton,
  DeploymentSubmitFailureAlert,
} from "./DeploymentSubmitFeedback.tsx";
import { describeDeploymentFailure } from "./deployment-form.ts";

describe("deployment submit feedback rendering", () => {
  it("renders a conflict explanation with retry guidance inline", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentSubmitFailureAlert, {
        failure: describeDeploymentFailure(
          new ConnectorConflict({
            message: "A deployment is already queued or running",
            kind: "active_operation",
          }),
        ),
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('data-failure-kind="conflict"');
    expect(html).toContain("A deployment is already active");
    expect(html).toContain("Wait for it to finish");
    expect(html).toContain("retry from this form");
    expect(html).toContain("preserved");
  });

  it("renders local validation field errors inline", () => {
    const html = renderToStaticMarkup(
      createElement(DeploymentSubmitFailureAlert, {
        failure: {
          kind: "validation",
          title: "Check deployment settings",
          message:
            "Fix the invalid fields and retry. Your form values have been preserved.",
          fieldErrors: [
            {
              field: "hostname",
              message: "Enter a hostname for Caddy Domain.",
            },
          ],
        },
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("Check deployment settings");
    expect(html).toContain("Fix the invalid fields and retry");
    expect(html).toContain("hostname");
    expect(html).toContain("Enter a hostname for Caddy Domain.");
  });

  it("disables the deploy button while submitting or unavailable and re-enables retry", () => {
    const submittingHtml = renderToStaticMarkup(
      createElement(DeploymentSubmitButton, {
        submitting: true,
        onDeploy: () => {},
      }),
    );
    expect(submittingHtml).toContain('disabled=""');
    expect(submittingHtml).toContain('aria-busy="true"');
    expect(submittingHtml).toContain("Starting deployment…");
    expect(submittingHtml).not.toContain(">Deploy<");

    const retryHtml = renderToStaticMarkup(
      createElement(DeploymentSubmitButton, {
        submitting: false,
        onDeploy: () => {},
      }),
    );
    expect(retryHtml).not.toContain('disabled=""');
    expect(retryHtml).toContain(">Deploy<");
    expect(retryHtml).not.toContain("Starting deployment…");

    const identityUnavailableHtml = renderToStaticMarkup(
      createElement(DeploymentSubmitButton, {
        submitting: false,
        disabled: true,
        onDeploy: () => {},
      }),
    );
    expect(identityUnavailableHtml).toContain('disabled=""');
    expect(identityUnavailableHtml).toContain(">Deploy<");
  });
});
