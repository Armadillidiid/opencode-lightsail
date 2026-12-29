import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Cause, Exit } from "effect";
import { useEffect, useState } from "react";
import { connectorStateAtom, getDeploymentAtom } from "#/lib/connector.ts";
import {
  createDeploymentPolling,
  initialDeploymentProgressState,
  type DeploymentProgressState,
} from "./deployment-progress.ts";
import { DeploymentProgressView } from "./DeploymentProgressView.tsx";

export function DeploymentProgressScreen({ id }: { readonly id: string }) {
  const navigate = useNavigate();
  const connectorState = useAtomValue(connectorStateAtom);
  const connected = connectorState.status === "connected";
  const getDeployment = useAtomSet(getDeploymentAtom, {
    mode: "promiseExit",
  });
  const [progress, setProgress] = useState<DeploymentProgressState>(
    initialDeploymentProgressState,
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!connected) {
      return;
    }
    const polling = createDeploymentPolling({
      id,
      fetchSnapshot: async ({ id: deploymentId, afterSeq }) => {
        const exit = await getDeployment({
          id: deploymentId,
          afterSeq,
        });
        if (Exit.isFailure(exit)) {
          throw Cause.squash(exit.cause);
        }
        return exit.value;
      },
      onUpdate: (next) => {
        setProgress(next);
      },
    });
    polling.start();
    return () => {
      polling.stop();
    };
  }, [attempt, connected, getDeployment, id]);

  const handleRetry = () => {
    setProgress((current) => ({
      snapshot: current.snapshot,
      loading: current.snapshot === undefined,
      polling: false,
      requestError: undefined,
    }));
    setAttempt((current) => current + 1);
  };

  return (
    <DeploymentProgressView
      id={id}
      progress={progress}
      onRetry={handleRetry}
      onNewDeployment={() => {
        void navigate({ to: "/" });
      }}
    />
  );
}
