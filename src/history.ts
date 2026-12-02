import { HISTORY_LIMIT } from "./constants";
import { ArborOutputState, BranchHistoryEntry, BranchTreeMetadata, BranchBlockId } from "./types";
import { cloneMetadata } from "./model/tree";
import { deepClone } from "./utils";

export class BranchHistory {
  private undoStack: BranchHistoryEntry[] = [];
  private redoStack: BranchHistoryEntry[] = [];

  constructor(private readonly onDiscard?: (ids: readonly string[]) => void) {}

  private discard(entries: BranchHistoryEntry[]): void {
    const ids = entries.flatMap(entry => entry.externalOperationId ? [entry.externalOperationId] : []);
    if (ids.length) this.onDiscard?.(ids);
  }

  push(
    label: string,
    metadata: BranchTreeMetadata,
    outputState: ArborOutputState,
    selectedBlockId: BranchBlockId | null,
    externalOperationId?: string
  ): void {
    this.undoStack.push({
      label,
      metadata: cloneMetadata(metadata),
      outputState: deepClone(outputState),
      selectedBlockId,
      ...(externalOperationId ? { externalOperationId } : {})
    });

    const expired = this.undoStack.length > HISTORY_LIMIT ? this.undoStack.splice(0, 1) : [];
    this.discard(expired.concat(this.redoStack));
    this.redoStack = [];
  }

  undo(current: BranchHistoryEntry): BranchHistoryEntry | null {
    const previous = this.undoStack.pop() ?? null;
    if (!previous) {
      return null;
    }

    this.redoStack.push({
      label: current.label,
      metadata: cloneMetadata(current.metadata),
      outputState: deepClone(current.outputState),
      selectedBlockId: current.selectedBlockId,
      ...(previous.externalOperationId ? { externalOperationId: previous.externalOperationId } : {})
    });
    return previous;
  }

  redo(current: BranchHistoryEntry): BranchHistoryEntry | null {
    const next = this.redoStack.pop() ?? null;
    if (!next) {
      return null;
    }

    this.undoStack.push({
      label: current.label,
      metadata: cloneMetadata(current.metadata),
      outputState: deepClone(current.outputState),
      selectedBlockId: current.selectedBlockId,
      ...(next.externalOperationId ? { externalOperationId: next.externalOperationId } : {})
    });
    return next;
  }

  clear(): void {
    this.discard(this.undoStack.concat(this.redoStack));
    this.undoStack = [];
    this.redoStack = [];
  }

  peekUndo(): BranchHistoryEntry | null {
    return deepClone(this.undoStack[this.undoStack.length - 1] ?? null);
  }

  peekRedo(): BranchHistoryEntry | null {
    return deepClone(this.redoStack[this.redoStack.length - 1] ?? null);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
