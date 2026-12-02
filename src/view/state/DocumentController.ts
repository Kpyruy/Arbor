import type { TFile } from "obsidian";
import { BranchHistory } from "../../history";
import { cloneMetadata, createEmptyTree, ensureSelectedBlock, getBlock, updateBlockContent } from "../../model/tree";
import { createDefaultOutputState, FULL_OUTPUT_PROFILE_ID, getActiveOutputProfile, reconcileProfilesAfterTreeChange } from "../../outputProfiles";
import { buildBranchDocument, parseBranchDocument, updateStoredOrientation } from "../../storage/document";
import { normalizeOverviewOrientation } from "../../overviewOrientation";
import { loadImportedBranchDocument } from "../../storage/reconcile";
import { StorageAmbiguityError } from "../../storage/sourceMap";
import type { BranchTransferCoordinator } from "../../storage/BranchTransferCoordinator";
import type { TransferNoteChange, TransferRequest } from "../../storage/TransferJournal";
import { linearizeTree, normalizeMetadata } from "../../storage/serializer";
import type { ArborOutputProfile, ArborOutputState, BranchBlockId, BranchHistoryEntry, BranchTreeMetadata, BranchTreeMutationResult, ImportedBranchDocument, ArborBranchOrientation, ArborOverviewOrientation } from "../../types";
import { deepClone } from "../../utils";
import type { EditingSession, LoadedFileIdentity, LoadedFileState } from "./viewTypes";

export interface DocumentPort {
  getFile(): TFile | null;
  cachedRead(file: TFile): Promise<string>;
  process(file: TFile, transform: (text: string) => string): Promise<string>;
  markOwnWrite(path: string): void;
  rememberManagedNote(path: string): void;
  commitEditIfNeeded(): Promise<void>;
  clearEditingSession(): void;
  beforeOverviewEditSave(): void;
  onMutationPrepared(autofocusSelection: boolean, previousSelection?: BranchBlockId | null): void;
  onSelectionRestored(): void;
  onEditedBlockSaved(session: EditingSession): void;
  onProfileActivated(): void;
  requestRender(): void;
  notify(message: string): void;
  reportError(message: string, error: unknown): void;
  transfers?(): BranchTransferCoordinator;
}

export class DocumentConflictError extends Error {
  constructor(readonly filePath: string) {
    super(`The note "${filePath}" changed on disk. Reload it before saving; your draft is retained.`);
    this.name = "DocumentConflictError";
  }
}

export class DocumentLoadChangedError extends Error {
  constructor() {
    super("The Arbor note was closed or reloaded before the save completed.");
    this.name = "DocumentLoadChangedError";
  }
}

export class DocumentWriteError extends Error {
  constructor(readonly filePath: string, readonly cause: unknown) {
    super(`Could not write the note "${filePath}": ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "DocumentWriteError";
  }
}

type WriteLifetime = LoadedFileIdentity;
const orientationFields = ["overviewOrientation", "branchOrientation"] as const;
type OrientationField = typeof orientationFields[number];

function copyOrientations(dest: BranchTreeMetadata, source: BranchTreeMetadata | null): void {
  for (const field of orientationFields) {
    const orientation = source?.[field];
    if (orientation) dest[field] = orientation;
    else delete dest[field];
  }
}

export function buildLoadedFileState(
  parsed: ReturnType<typeof parseBranchDocument>,
  loaded: ImportedBranchDocument,
  preferredSelectedBlockId: string | null,
  diskText: string
): LoadedFileState {
  return {
    diskText,
    frontmatter: parsed.frontmatter,
    metadata: loaded.metadata,
    outputState: loaded.outputState,
    outputRaw: loaded.outputRaw,
    outputError: loaded.outputError,
    selectedBlockId: ensureSelectedBlock(loaded.metadata, preferredSelectedBlockId),
    staleMetadata: loaded.staleMetadata,
    origin: loaded.origin,
    linearized: linearizeTree(loaded.metadata)
  };
}

export class DocumentController {
  private readonly history = new BranchHistory(ids => { void this.port.transfers?.().releaseHistory(ids); });
  private state: LoadedFileState | null = null;
  private pendingWrites = 0;
  private writes: Promise<unknown> = Promise.resolve();
  private loadEpoch = 0;
  private loadedFile: LoadedFileIdentity | null = null;
  private interruptedHistory: {
    lifetime: WriteLifetime;
    id: string;
    direction: "undo" | "redo";
    current: BranchHistoryEntry;
  } | null = null;

  constructor(private readonly port: DocumentPort) {}

  getState(): Readonly<LoadedFileState> | null { return this.state; }

  replaceLoadedState(state: LoadedFileState, file = this.port.getFile()): void {
    this.loadEpoch += 1;
    this.state = state;
    this.loadedFile = file ? { file, path: file.path, epoch: this.loadEpoch } : null;
    const pending = this.interruptedHistory;
    if (pending && this.loadedFile?.file === pending.lifetime.file && this.loadedFile.path === pending.lifetime.path) {
      pending.lifetime = this.loadedFile;
    }
  }

  getLoadedFileIdentity(): LoadedFileIdentity | null {
    const loaded = this.loadedFile;
    return this.state && loaded && loaded.epoch === this.loadEpoch && this.port.getFile() === loaded.file
      && loaded.file.path === loaded.path ? loaded : null;
  }

  setSelection(id: string | null): void {
    if (this.state) this.state.selectedBlockId = id;
  }

  reset(): void {
    this.loadEpoch += 1;
    this.state = null;
    this.loadedFile = null;
    this.clearHistory();
  }

  clearHistory(): void {
    this.interruptedHistory = null;
    this.history.clear();
  }
  invalidateLoad(): void { this.loadEpoch += 1; this.loadedFile = null; }
  isWriting(): boolean { return this.pendingWrites > 0; }

  acceptOverviewOrientation(value: ArborOverviewOrientation | null): void {
    if (!this.state) return;
    if (value) this.state.metadata.overviewOrientation = value;
    else delete this.state.metadata.overviewOrientation;
  }

  private orientationOnlyChange(baseline: string, text: string): boolean {
    const before = parseBranchDocument(baseline).metadata;
    const after = parseBranchDocument(text).metadata;
    if (!before || !after) return false;
    const changed = orientationFields.filter(field => before[field] !== after[field]);
    if (!changed.length) return false;
    const apply = (fields: OrientationField[]) => fields.reduce((result, field) =>
      updateStoredOrientation(result, field, after[field] ?? null, before), baseline);
    // Independent updates can append the optional fields in either order.
    return apply(changed) === text || (changed.length > 1 && apply(changed.reverse()) === text);
  }

  syncOrientationOnlyChange(text: string): boolean {
    const state = this.state;
    if (!state) return false;
    if (state.diskText !== text && !this.orientationOnlyChange(state.diskText, text)) return false;
    copyOrientations(state.metadata, parseBranchDocument(text).metadata);
    state.diskText = text;
    return true;
  }

  private lifetime(): WriteLifetime | null {
    if (!this.state) return null;
    const loaded = this.getLoadedFileIdentity();
    if (!loaded) throw new DocumentLoadChangedError();
    try {
      loadImportedBranchDocument(this.state.diskText);
    } catch (error) {
      if (!(error instanceof StorageAmbiguityError)) throw error;
      this.port.notify(error.message);
      throw error;
    }
    return loaded;
  }

  private assertSafeStorageText(text: string): void {
    loadImportedBranchDocument(text);
  }

  private isCurrentLifetime(lifetime: WriteLifetime): boolean {
    return this.getLoadedFileIdentity() === lifetime;
  }

  private assertLifetime(lifetime: WriteLifetime): void {
    if (!this.isCurrentLifetime(lifetime)) {
      throw new DocumentLoadChangedError();
    }
  }

  private enqueue<Result>(lifetime: WriteLifetime, reason: string, operation: () => Promise<Result>): Promise<Result> {
    this.pendingWrites += 1;
    const write = this.writes.then(async () => {
      this.assertLifetime(lifetime);
      return operation();
    }).catch((error: unknown) => {
      this.port.reportError(`[Arbor] Failed to persist state after ${reason}`, error);
      this.port.notify(error instanceof DocumentConflictError || error instanceof DocumentLoadChangedError || error instanceof StorageAmbiguityError
        ? error.message : `Arbor could not save the note after "${reason}".`);
      throw error;
    }).finally(() => { this.pendingWrites -= 1; });
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async afterEditor<Result>(reason: string, operation: (lifetime: WriteLifetime) => Promise<Result>, fallback: Result): Promise<Result> {
    const lifetime = this.lifetime();
    if (!lifetime) return fallback;
    await this.port.commitEditIfNeeded();
    this.assertLifetime(lifetime);
    return this.enqueue(lifetime, reason, () => operation(lifetime));
  }

  private async processWrite(lifetime: WriteLifetime, transform: (text: string) => string): Promise<string> {
    let transformFailed = false;
    let transformError: unknown;
    let persisted: string;
    try {
      persisted = await this.port.process(lifetime.file, text => {
        try {
          return transform(text);
        } catch (error) {
          transformFailed = true;
          transformError = error;
          throw error;
        }
      });
    } catch (error) {
      if ((transformFailed && error === transformError) || error instanceof DocumentConflictError || error instanceof DocumentLoadChangedError) throw error;
      throw new DocumentWriteError(lifetime.path, error);
    }
    this.port.markOwnWrite(lifetime.path);
    return persisted;
  }

  private async writeCandidate(lifetime: WriteLifetime, candidate: LoadedFileState): Promise<boolean> {
    this.assertLifetime(lifetime);
    const baseline = this.state!.diskText;
    candidate.metadata = normalizeMetadata(candidate.metadata);
    candidate.linearized = linearizeTree(candidate.metadata);
    const persisted = await this.processWrite(lifetime, text => {
      this.assertLifetime(lifetime);
      this.assertSafeStorageText(text);
      if (text !== baseline && !this.orientationOnlyChange(baseline, text)) throw new DocumentConflictError(lifetime.path);
      copyOrientations(candidate.metadata, parseBranchDocument(text).metadata);
      return buildBranchDocument(candidate.frontmatter, candidate.linearized.body, candidate.metadata,
        candidate.outputState, candidate.outputError ? candidate.outputRaw : undefined);
    });
    this.port.rememberManagedNote(lifetime.path);
    if (!this.isCurrentLifetime(lifetime)) return false;
    candidate.diskText = persisted;
    candidate.outputRaw = parseBranchDocument(persisted).outputRaw;
    candidate.origin = "metadata";
    candidate.staleMetadata = null;
    this.state = candidate;
    return true;
  }

  async saveOverviewOrientation(value: ArborOverviewOrientation | null): Promise<void> {
    await this.saveOrientation("overviewOrientation", value, "Tree Overview");
  }

  async saveBranchOrientation(value: ArborBranchOrientation | null): Promise<void> {
    await this.saveOrientation("branchOrientation", value, "Branch Editor");
  }

  private async saveOrientation(field: OrientationField, value: ArborOverviewOrientation | ArborBranchOrientation | null,
    viewName: string): Promise<void> {
    const lifetime = this.lifetime();
    if (!lifetime) throw new Error("No Arbor note is loaded");
    if (value !== null && !normalizeOverviewOrientation(value)) throw new Error(`Invalid ${viewName} orientation`);
    await this.enqueue(lifetime, `Change ${viewName} orientation`, async () => {
      const candidate = deepClone(this.state!);
      const baseline = candidate.diskText;
      const persisted = await this.processWrite(lifetime, text => {
        this.assertLifetime(lifetime);
        this.assertSafeStorageText(text);
        if (text !== baseline && !this.orientationOnlyChange(baseline, text)) throw new DocumentConflictError(lifetime.path);
        return updateStoredOrientation(text, field, value, candidate.metadata);
      });
      if (!this.isCurrentLifetime(lifetime)) return;
      candidate.diskText = persisted;
      copyOrientations(candidate.metadata, parseBranchDocument(persisted).metadata);
      this.state = candidate;
    });
  }

  async readLoadedFileState(file: TFile, preferredSelectedBlockId: string | null): Promise<{
    state: LoadedFileState; loaded: ImportedBranchDocument; parsed: ReturnType<typeof parseBranchDocument>;
  }> {
    const readEpoch = this.loadEpoch;
    const readPath = file.path;
    const text = await this.port.cachedRead(file);
    const parsed = parseBranchDocument(text);
    try {
      const loaded = loadImportedBranchDocument(text);
      return { state: buildLoadedFileState(parsed, loaded, preferredSelectedBlockId, text), loaded, parsed };
    } catch (error) {
      if (error instanceof StorageAmbiguityError && this.loadEpoch === readEpoch
        && this.port.getFile() === file && file.path === readPath) {
        this.invalidateLoad();
        this.port.notify(error.message);
      }
      throw error;
    }
  }

  async persistState(reason: string): Promise<void> {
    const lifetime = this.lifetime();
    if (!lifetime) return;
    await this.enqueue(lifetime, reason, async () => { await this.writeCandidate(lifetime, deepClone(this.state!)); });
  }

  async applyBranchTransfer(request: TransferRequest, selection: BranchBlockId | null) {
    const label = request.operation === "move" ? "Move branch to new note" : "Copy branch to new note";
    return this.afterEditor(label, async lifetime => {
      const coordinator = this.port.transfers?.();
      if (!coordinator || request.source.path !== lifetime.path || request.source.before !== this.state!.diskText) {
        throw new DocumentConflictError(lifetime.path);
      }
      const before = this.currentHistorySnapshot(label);
      let recorded = false;
      const protectHistory = () => {
        if (recorded || !this.isCurrentLifetime(lifetime)) return;
        this.history.push(label, before.metadata, before.outputState, before.selectedBlockId, request.operationId);
        recorded = true;
      };
      coordinator.retainHistory(request.operationId);
      try {
        const result = await coordinator.execute(request, async change => {
          await this.writeTransferSource(lifetime, change, selection);
          // An older ordinary Undo must not cross a source write whose journal still needs recovery.
          protectHistory();
        });
        if (this.isCurrentLifetime(lifetime)) {
          protectHistory();
          this.port.onMutationPrepared(false, before.selectedBlockId);
          this.port.requestRender();
        }
        return result;
      } finally {
        if (!recorded) void coordinator.releaseHistory([request.operationId]);
      }
    }, null);
  }

  private async writeTransferSource(lifetime: WriteLifetime, change: TransferNoteChange, selection: BranchBlockId | null): Promise<void> {
    this.assertLifetime(lifetime);
    if (change.path !== lifetime.path || this.state!.diskText !== change.before) throw new DocumentConflictError(lifetime.path);
    const candidate = buildLoadedFileState(parseBranchDocument(change.after), loadImportedBranchDocument(change.after), selection, change.after);
    const persisted = await this.processWrite(lifetime, text => {
      this.assertLifetime(lifetime);
      if (text !== change.before) throw new DocumentConflictError(lifetime.path);
      return change.after;
    });
    if (persisted !== change.after) throw new DocumentConflictError(lifetime.path);
    if (!this.isCurrentLifetime(lifetime)) return;
    this.state = candidate;
    this.port.requestRender();
  }

  async applyMutation(label: string, mutate: (metadata: BranchTreeMetadata) => BranchTreeMutationResult | null, autofocusSelection = false, onCommitted?: () => void): Promise<void> {
    await this.afterEditor(label, async lifetime => {
      const before = this.currentHistorySnapshot(label);
      const candidate = deepClone(this.state!);
      const result = mutate(cloneMetadata(candidate.metadata));
      if (!result) return;
      candidate.metadata = normalizeMetadata(result.metadata);
      candidate.outputState = reconcileProfilesAfterTreeChange(before.metadata, candidate.metadata, candidate.outputState, result.duplicateMap);
      candidate.selectedBlockId = ensureSelectedBlock(candidate.metadata, result.selectedBlockId);
      if (!await this.writeCandidate(lifetime, candidate)) return;
      this.history.push(label, before.metadata, before.outputState, before.selectedBlockId);
      this.port.onMutationPrepared(autofocusSelection, before.selectedBlockId);
      onCommitted?.();
      this.port.requestRender();
    }, undefined);
  }

  async commitEditedBlock(session: EditingSession): Promise<void> {
    const lifetime = this.lifetime();
    if (!lifetime) throw new DocumentLoadChangedError();
    const saved = { ...session };
    if ((saved.filePath !== undefined && saved.filePath !== lifetime.path)
      || (saved.loadedFile && saved.loadedFile !== lifetime)) throw new DocumentLoadChangedError();
    await this.enqueue(lifetime, "Edit block", async () => {
      const before = this.currentHistorySnapshot("Edit block");
      const candidate = deepClone(this.state!);
      const block = getBlock(candidate.metadata, saved.blockId);
      if (!block || block.content !== saved.originalContent) throw new DocumentConflictError(lifetime.path);
      candidate.metadata = updateBlockContent(candidate.metadata, saved.blockId, saved.value);
      candidate.selectedBlockId = saved.blockId;
      if (saved.origin === "overview") this.port.beforeOverviewEditSave();
      if (!await this.writeCandidate(lifetime, candidate)) return;
      this.history.push("Edit block", before.metadata, before.outputState, before.selectedBlockId);
      this.port.onEditedBlockSaved(saved);
      this.port.requestRender();
    });
  }

  async applyActiveOutputProfile(next: ArborOutputState): Promise<ArborOutputState> {
    return this.writeOutput("Switch output profile", next, false, true);
  }

  async applyOutputProfileMutation(label: string, next: ArborOutputState): Promise<ArborOutputState> {
    return this.writeOutput(label, next, true, false);
  }

  private async writeOutput(label: string, next: ArborOutputState, recordHistory: boolean, activate: boolean): Promise<ArborOutputState> {
    if (!this.state || this.state.outputError) return deepClone(this.state?.outputState ?? createDefaultOutputState());
    const output = deepClone(next);
    return this.afterEditor(label, async lifetime => {
      if (this.state!.outputError) return deepClone(this.state!.outputState);
      const before = this.currentHistorySnapshot(label);
      const candidate = deepClone(this.state!);
      candidate.outputState = output;
      if (!await this.writeCandidate(lifetime, candidate)) return deepClone(candidate.outputState);
      if (recordHistory) this.history.push(label, before.metadata, before.outputState, before.selectedBlockId);
      if (activate) this.port.onProfileActivated();
      else this.port.onMutationPrepared(false);
      this.port.requestRender();
      return deepClone(candidate.outputState);
    }, createDefaultOutputState());
  }

  async resetInvalidOutputProfiles(): Promise<ArborOutputState> {
    if (!this.state?.outputError) return deepClone(this.state?.outputState ?? createDefaultOutputState());
    return this.afterEditor("Reset output profiles", async lifetime => {
      const candidate = deepClone(this.state!);
      candidate.outputState = createDefaultOutputState();
      candidate.outputRaw = "";
      candidate.outputError = null;
      if (!await this.writeCandidate(lifetime, candidate)) return deepClone(candidate.outputState);
      this.port.requestRender();
      return deepClone(candidate.outputState);
    }, createDefaultOutputState());
  }

  async applyOutputMutation(label: string, mutate: (profile: ArborOutputProfile, metadata: BranchTreeMetadata) => ArborOutputProfile | null): Promise<void> {
    if (!this.state || this.state.outputError) return;
    await this.afterEditor(label, async lifetime => {
      if (this.state!.outputError) return;
      const before = this.currentHistorySnapshot(label);
      const candidate = deepClone(this.state!);
      const active = getActiveOutputProfile(candidate.outputState);
      if (active.id === FULL_OUTPUT_PROFILE_ID) return;
      const updated = mutate(deepClone(active), candidate.metadata);
      if (!updated) return;
      candidate.outputState.profiles = candidate.outputState.profiles.map(profile => profile.id === active.id ? updated : profile);
      if (!await this.writeCandidate(lifetime, candidate)) return;
      this.history.push(label, before.metadata, before.outputState, before.selectedBlockId);
      this.port.onMutationPrepared(false);
      this.port.requestRender();
    }, undefined);
  }

  async undo(): Promise<void> { await this.applyHistory("undo"); }
  async redo(): Promise<void> { await this.applyHistory("redo"); }

  tryResumeBranchTransfer(id: string, hasDraft: () => boolean): Promise<void> | null {
    const pending = this.interruptedHistory;
    if (!pending || pending.id !== id || !this.isCurrentLifetime(pending.lifetime)) return null;
    return this.enqueue(pending.lifetime, "Resume branch transfer", async () => {
      const { direction, lifetime, current } = pending;
      const snapshot = direction === "undo" ? this.history.peekUndo() : this.history.peekRedo();
      if (hasDraft()) {
        throw new Error("Finish the current edit before resuming the interrupted branch transfer.");
      }
      if (this.interruptedHistory !== pending || snapshot?.externalOperationId !== id) {
        throw new Error("The note's history changed. Review the interrupted branch transfer before continuing.");
      }
      const coordinator = this.port.transfers?.();
      if (!coordinator) throw new Error("Branch transfer recovery is unavailable.");
      const expected = await coordinator.resume(id, change => this.writeTransferSource(lifetime, change, snapshot.selectedBlockId));
      if (!this.isCurrentLifetime(lifetime)) return;
      if (expected !== null && this.state!.diskText !== expected) {
        const text = await this.port.cachedRead(lifetime.file);
        if (!this.isCurrentLifetime(lifetime)) return;
        if (text !== expected) throw new DocumentConflictError(lifetime.path);
        this.state = buildLoadedFileState(parseBranchDocument(text), loadImportedBranchDocument(text), snapshot.selectedBlockId, text);
      }
      this.finishHistory(direction, current);
    });
  }

  private finishHistory(direction: "undo" | "redo", current: BranchHistoryEntry): void {
    this.interruptedHistory = null;
    this.history[direction](current);
    this.port.clearEditingSession();
    this.port.onSelectionRestored();
    this.port.requestRender();
  }

  private async applyHistory(direction: "undo" | "redo"): Promise<void> {
    if (!this.state || (direction === "undo" ? !this.history.canUndo() : !this.history.canRedo())) return;
    const label = direction === "undo" ? "Undo" : "Redo";
    await this.afterEditor(label, async lifetime => {
      const snapshot = direction === "undo" ? this.history.peekUndo() : this.history.peekRedo();
      if (!snapshot) return;
      const pending = this.interruptedHistory;
      if (pending?.lifetime === lifetime && (pending.id !== snapshot.externalOperationId || pending.direction !== direction)) {
        throw new Error("Resume the interrupted branch transfer before changing history.");
      }
      const current = pending?.lifetime === lifetime ? pending.current : this.currentHistorySnapshot("Current state");
      if (snapshot.externalOperationId) {
        const id = snapshot.externalOperationId;
        const coordinator = this.port.transfers?.();
        if (!coordinator) throw new Error("Branch transfer recovery is unavailable.");
        try {
          await coordinator[direction](id, change => this.writeTransferSource(lifetime, change, snapshot.selectedBlockId), () => {
            if (this.isCurrentLifetime(lifetime)) this.interruptedHistory = { lifetime, id, direction, current };
          });
        } catch (error) {
          if (error instanceof Error) this.port.notify(error.message);
          throw error;
        }
        if (!this.isCurrentLifetime(lifetime)) return;
      } else {
        const candidate = deepClone(this.state!);
        candidate.metadata = cloneMetadata(snapshot.metadata);
        candidate.outputState = deepClone(snapshot.outputState);
        candidate.selectedBlockId = ensureSelectedBlock(candidate.metadata, snapshot.selectedBlockId);
        if (!await this.writeCandidate(lifetime, candidate)) return;
      }
      this.finishHistory(direction, current);
    }, undefined);
  }

  async rebuildTreeFromMetadata(): Promise<void> {
    const file = this.port.getFile();
    if (!file || !this.state) {
      return;
    }

    await this.port.commitEditIfNeeded();

    const text = await this.port.cachedRead(this.port.getFile()!);
    const parsed = parseBranchDocument(text);
    if (!parsed.metadata && !this.state.staleMetadata) {
      this.port.notify("No stored metadata was found in this note.");
      return;
    }

    const restored = cloneMetadata(parsed.metadata ?? this.state.staleMetadata ?? createEmptyTree());
    const beforeMetadata = cloneMetadata(this.state.metadata);
    this.history.push(
      "Rebuild tree from metadata",
      this.state.metadata,
      this.state.outputState,
      this.state.selectedBlockId
    );
    this.state.metadata = restored;
    this.state.outputState = reconcileProfilesAfterTreeChange(
      beforeMetadata,
      restored,
      this.state.outputState
    );
    this.state.selectedBlockId = ensureSelectedBlock(restored, this.state.selectedBlockId);
    this.state.linearized = linearizeTree(restored);
    this.state.origin = "metadata";
    this.state.staleMetadata = null;
    this.port.clearEditingSession();
    this.port.onSelectionRestored();
    await this.persistState("Rebuild tree from metadata");
    this.port.requestRender();
  }

  private currentHistorySnapshot(label: string): BranchHistoryEntry {
    return {
      label,
      metadata: cloneMetadata(this.state?.metadata ?? createEmptyTree()),
      outputState: deepClone(this.state?.outputState ?? createDefaultOutputState()),
      selectedBlockId: this.state?.selectedBlockId ?? null
    };
  }

}
