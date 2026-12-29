import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { useCallback, useState } from "react";
import {
  useDeleteDeployment,
  type DeleteDeploymentAtom,
} from "./use-delete-deployment.ts";

export interface UseDeletionDialogOptions {
  readonly deleteAtom?: DeleteDeploymentAtom;
  readonly onDeleted: (snapshot: DeploymentSnapshot) => void;
}

/**
 * Shared state and submit flow for the destructive Deployment deletion dialog:
 * manages the single target id, invokes DELETE, and hands the accepted snapshot
 * to the screen-specific refresh/navigation callback.
 */
export function useDeletionDialog({
  deleteAtom,
  onDeleted,
}: UseDeletionDialogOptions) {
  const deleteDeployment = useDeleteDeployment(deleteAtom);
  const [targetId, setTargetId] = useState<string | undefined>(undefined);

  const openDeleteDialog = useCallback((id: string) => {
    setTargetId(id);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    setTargetId(undefined);
  }, []);

  const confirmDelete = useCallback(
    async (id: string) => {
      const snapshot = await deleteDeployment(id);
      onDeleted(snapshot);
    },
    [deleteDeployment, onDeleted],
  );

  return {
    targetId,
    openDeleteDialog,
    closeDeleteDialog,
    confirmDelete,
  };
}
