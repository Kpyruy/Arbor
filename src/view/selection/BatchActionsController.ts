import { deleteSelectedSubtrees, duplicateSelectedSubtrees, getSelectedSubtreeIds, moveSelectedSubtrees } from "../../model/subtreeOperations";
import { getBlock, getChildren, setBlockCollapsed } from "../../model/tree";
import { getActiveOutputProfile, setBlocksOnlyState } from "../../outputProfiles";
import type { BranchBlockId } from "../../types";
import type { DocumentController } from "../state/DocumentController";
import type { LoadedFileState } from "../state/viewTypes";

export type BatchAction = "move" | "duplicate" | "delete" | "include" | "exclude";

interface BatchActionsPort {
  getState(): LoadedFileState | null;
  mutateTree: DocumentController["applyMutation"];
  mutateProfile: DocumentController["applyOutputMutation"];
  confirmDelete(count: number): Promise<boolean>;
  notify(message: string): void;
  changed(): void;
}

export class BatchActionsController {
  busy = false;

  constructor(private readonly port: BatchActionsPort) {}

  async run(action: BatchAction, ids: readonly BranchBlockId[], current: () => boolean, committed: () => void,
    target?: BranchBlockId | null
  ): Promise<void> {
    const state = this.port.getState();
    if (this.busy || !state || !ids.length || !current() || (action === "move" && target === undefined)) return;

    this.busy = true;
    this.port.changed();
    try {
      if (action === "include" || action === "exclude") {
        const profileId = getActiveOutputProfile(state.outputState).id;
        await this.port.mutateProfile(action === "include" ? "Include selected blocks" : "Exclude selected blocks", (profile, metadata) =>
          current() && profile.id === profileId && ids.every(id => getBlock(metadata, id))
            ? setBlocksOnlyState(metadata, profile, ids, action) : null);
        return;
      }

      const expected = action === "delete" ? getSelectedSubtreeIds(state.metadata, ids) : null;
      if (expected && (!expected.size || !await this.port.confirmDelete(expected.size))) return;
      if (!current()) return;
      const label = action === "delete" ? "Delete selected subtrees" : action === "duplicate" ? "Duplicate selected subtrees" : "Move selected subtrees";
      await this.port.mutateTree(label, metadata => {
        if (!current() || !ids.every(id => getBlock(metadata, id))) return null;
        if (expected) {
          const affected = getSelectedSubtreeIds(metadata, ids);
          if (affected.size !== expected.size || [...affected].some(id => !expected.has(id))) {
            this.port.notify("The selected branches changed. Review them before deleting.");
            return null;
          }
        }
        const result = action === "delete" ? deleteSelectedSubtrees(metadata, ids, this.port.getState()?.selectedBlockId ?? null)
          : action === "duplicate" ? duplicateSelectedSubtrees(metadata, ids)
          : moveSelectedSubtrees(metadata, ids, target ?? null, getChildren(metadata, target ?? null).length);
        if (result.metadata === metadata) return null;
        if (action === "move" && target && getBlock(result.metadata, target)?.collapsed) {
          result.metadata = setBlockCollapsed(result.metadata, target, false);
        }
        return result;
      }, false, () => { if (current()) committed(); });
    } finally {
      this.busy = false;
      this.port.changed();
    }
  }
}
