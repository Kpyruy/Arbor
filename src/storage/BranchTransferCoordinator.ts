import { parseBranchDocument } from "./document";
import { loadImportedBranchDocument } from "./reconcile";
import { isTerminalTransfer, isTransferJournal, type TransferJournal, type TransferJournalPort, type TransferLinkReview,
  type TransferNoteChange, type TransferPhase, type TransferRequest } from "./TransferJournal";

export type TransferSourceWrite = (change: TransferNoteChange) => Promise<void>;

export class TransferDestinationExistsError extends Error {
  constructor(path: string) { super(`"${path}" already exists. Review the destination again.`); }
}

export interface TransferFiles {
  read(path: string): Promise<string | null>;
  create(path: string, text: string): Promise<void>;
  replace: TransferSourceWrite;
  trash(path: string, expected: string): Promise<void>;
}

export interface TransferRecovery {
  operationId: string;
  phase: TransferPhase;
  action: "resume" | "keep-copy" | "manual-review";
  sourcePath: string;
  destinationPath: string;
}

export class BranchTransferCoordinator {
  private active: Promise<unknown> | null = null;
  private transferring = false;
  private readonly historyIds = new Set<string>();

  constructor(private readonly files: TransferFiles, private readonly journal: TransferJournalPort) {}

  private async afterActive<T>(run: () => Promise<T>): Promise<T> {
    while (this.active) await this.active.catch(() => undefined);
    const operation = Promise.resolve().then(run);
    this.active = operation;
    try { return await operation; } finally { this.active = null; }
  }

  private async exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.transferring) throw new Error("Another branch transfer is in progress.");
    this.transferring = true;
    try { return await this.afterActive(run); } finally { this.transferring = false; }
  }

  retainHistory(id: string): void { this.historyIds.add(id); }

  releaseHistory(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.historyIds.delete(id);
    return this.afterActive(async () => { for (const id of ids) await this.retireIfUnused(id); });
  }

  private async retireIfUnused(id: string): Promise<void> {
    if (this.historyIds.has(id)) return;
    try { await this.journal.retire(id); }
    catch (error) { console.warn("[Arbor] Couldn't clean up an old branch transfer journal", error); }
  }

  async execute(request: TransferRequest, writeSource?: TransferSourceWrite): Promise<TransferLinkReview> {
    return this.exclusive(async () => {
      const record: TransferJournal = { ...request, version: 1, phase: "prepared", appliedLinks: [] };
      if (!isTransferJournal(record) || await this.journal.read(record.operationId)) throw new Error("Invalid or repeated branch transfer.");
      await this.requireText(record.source.path, record.source.before);
      await this.requireVacant(record.destinationPath);
      this.verifyDestination(record);
      await this.journal.put(record);
      return this.forward(record, writeSource);
    });
  }

  private async requireText(path: string, expected: string): Promise<void> {
    if (await this.files.read(path) !== expected) throw new Error(`"${path}" changed. No overwrite was made.`);
  }

  private async requireVacant(path: string): Promise<void> {
    if (await this.files.read(path) !== null) throw new TransferDestinationExistsError(path);
  }

  private verifyDestination(record: TransferJournal): void {
    const parsed = parseBranchDocument(record.destinationText);
    if (record.format === "arbor") {
      const document = loadImportedBranchDocument(record.destinationText);
      if (!parsed.sourceMap || document.origin !== "metadata" || !document.metadata.blocks.length) throw new Error("Invalid Arbor destination.");
    } else if (parsed.metadataRaw || parsed.outputRaw) throw new Error("The Markdown copy contains Arbor control metadata.");
  }

  private async checkpoint(record: TransferJournal, phase: TransferPhase): Promise<void> {
    record.phase = phase;
    await this.journal.put(record);
  }

  private async forward(record: TransferJournal, writeSource?: TransferSourceWrite, resume = false): Promise<TransferLinkReview> {
    if (record.phase === "prepared") {
      try { await this.files.create(record.destinationPath, record.destinationText); }
      catch (error) {
        const found = await this.files.read(record.destinationPath);
        if (found !== null && found !== record.destinationText) throw new TransferDestinationExistsError(record.destinationPath);
        throw error;
      }
      await this.requireText(record.destinationPath, record.destinationText);
      await this.checkpoint(record, "destination-written");
    } else await this.requireText(record.destinationPath, record.destinationText);

    if (record.operation === "move" && record.phase === "destination-written") {
      try {
        await this.requireText(record.destinationPath, record.destinationText);
        if (!resume || await this.files.read(record.source.path) !== record.source.after) {
          if (writeSource) await writeSource(record.source);
          else await this.files.replace(record.source);
        }
        await this.requireText(record.source.path, record.source.after);
      } catch (error) {
        throw new Error(`Could not finish moving the source: ${error instanceof Error ? error.message : String(error)} The recovery copy is at "${record.destinationPath}".`);
      }
      await this.checkpoint(record, "source-written");
    }
    if (record.operation === "move") {
      await this.requireText(record.destinationPath, record.destinationText);
      await this.requireText(record.source.path, record.source.after);
      for (const change of record.confirmedLinks) {
        if (record.appliedLinks.includes(change.path) || record.unresolvedLinks.includes(change.path)) continue;
        const alreadyWritten = resume && record.pendingLink === change.path && await this.files.read(change.path) === change.after;
        record.pendingLink = change.path;
        await this.checkpoint(record, "links-pending");
        if (alreadyWritten) record.appliedLinks.push(change.path);
        else {
          try { await this.files.replace(change); record.appliedLinks.push(change.path); }
          catch {
            // A write can throw after reaching disk; leave the intent for recovery if its outcome is uncertain.
            if (await this.files.read(change.path) === change.after) throw new Error(`Review interrupted backlink write: "${change.path}".`);
            record.unresolvedLinks.push(change.path);
          }
        }
        delete record.pendingLink;
        await this.checkpoint(record, "links-pending");
      }
    }
    await this.checkpoint(record, "complete");
    return { operationId: record.operationId, path: record.destinationPath, unresolvedLinks: record.unresolvedLinks };
  }

  private async load(id: string, phase?: TransferPhase): Promise<TransferJournal> {
    const record = await this.journal.read(id);
    if (!record || (phase && record.phase !== phase)) throw new Error("The branch transfer is not in the expected state. Check its recovery record.");
    return record;
  }

  async undo(id: string, writeSource?: TransferSourceWrite, started?: () => void): Promise<void> {
    await this.exclusive(async () => {
      const record = await this.load(id, "complete");
      await this.preflightUndo(record, false);
      started?.();
      await this.checkpoint(record, "undo-prepared");
      await this.reverse(record, writeSource);
    });
  }

  private applied(record: TransferJournal): TransferNoteChange[] {
    return record.confirmedLinks.filter(change => record.appliedLinks.includes(change.path));
  }

  private async preflightUndo(record: TransferJournal, resume: boolean): Promise<void> {
    const destination = await this.files.read(record.destinationPath);
    if (destination !== record.destinationText && !(resume && destination === null
      && (record.phase === "undo-source-restored" || record.phase === "undo-destination-trashed"))) {
      throw new Error(`"${record.destinationPath}" changed. Undo was refused.`);
    }
    for (const change of [...this.applied(record), ...(record.operation === "move" ? [record.source] : [])]) {
      const current = await this.files.read(change.path);
      if (current !== change.after && !(resume && current === change.before)) throw new Error(`"${change.path}" changed. Undo was refused.`);
    }
  }

  private async reverse(record: TransferJournal, writeSource?: TransferSourceWrite): Promise<void> {
    if (record.phase === "undo-prepared") {
      for (const change of this.applied(record)) {
        if (await this.files.read(change.path) !== change.before) await this.files.replace({ ...change, before: change.after, after: change.before });
      }
      await this.checkpoint(record, "undo-links-restored");
    }
    if (record.phase === "undo-links-restored") {
      const { source } = record;
      if (record.operation === "move" && await this.files.read(source.path) !== source.before) {
        const change = { ...source, before: source.after, after: source.before };
        if (writeSource) await writeSource(change);
        else await this.files.replace(change);
      }
      await this.checkpoint(record, "undo-source-restored");
    }
    if (record.phase === "undo-source-restored") {
      if (record.operation === "move") await this.requireText(record.source.path, record.source.before);
      for (const change of this.applied(record)) await this.requireText(change.path, change.before);
      if (await this.files.read(record.destinationPath) !== null) await this.files.trash(record.destinationPath, record.destinationText);
      await this.checkpoint(record, "undo-destination-trashed");
    }
    await this.checkpoint(record, "undone");
  }

  async redo(id: string, writeSource?: TransferSourceWrite, started?: () => void): Promise<void> {
    await this.exclusive(async () => {
      const record = await this.load(id, "undone");
      await this.requireText(record.source.path, record.source.before);
      await this.requireVacant(record.destinationPath);
      record.confirmedLinks = this.applied(record);
      for (const change of record.confirmedLinks) await this.requireText(change.path, change.before);
      started?.();
      record.appliedLinks = [];
      await this.checkpoint(record, "prepared");
      await this.forward(record, writeSource);
    });
  }

  private async classify(record: TransferJournal): Promise<TransferRecovery["action"]> {
    if (record.phase.startsWith("undo-")) {
      try { await this.preflightUndo(record, true); return "resume"; }
      catch { return "manual-review"; }
    }
    const destination = await this.files.read(record.destinationPath);
    const source = await this.files.read(record.source.path);
    if (record.phase === "prepared") {
      if (destination === null && source === record.source.before) return "resume";
      return destination === record.destinationText && source === record.source.before ? "keep-copy" : "manual-review";
    }
    if (destination !== record.destinationText) return "manual-review";
    if (source === record.source.after || (source === record.source.before && record.phase === "destination-written")) return "resume";
    return record.phase === "destination-written" ? "keep-copy" : "manual-review";
  }

  async recover(): Promise<{ pending: TransferRecovery[]; unresolved: TransferLinkReview[]; invalid: string[] }> {
    return this.afterActive(async () => {
      const { records, invalid, unresolved } = await this.journal.scan();
      const pending: TransferRecovery[] = [];
      for (const record of records) {
        if (record.phase === "complete" && record.unresolvedLinks.length) unresolved.push({ operationId: record.operationId,
          path: record.destinationPath, unresolvedLinks: record.unresolvedLinks });
        if (isTerminalTransfer(record.phase)) await this.retireIfUnused(record.operationId);
        else pending.push({ operationId: record.operationId, phase: record.phase, action: await this.classify(record),
          sourcePath: record.source.path, destinationPath: record.destinationPath });
      }
      return { pending, unresolved, invalid };
    });
  }

  async resume(id: string, writeSource?: TransferSourceWrite): Promise<string | null> {
    return this.exclusive(async () => {
      const record = await this.load(id);
      if (isTerminalTransfer(record.phase)
        || await this.classify(record) !== "resume") throw new Error("Review this transfer manually; files were not changed.");
      const undoing = record.phase.startsWith("undo-");
      if (undoing) await this.reverse(record, writeSource);
      else await this.forward(record, writeSource, true);
      await this.retireIfUnused(id);
      return record.operation === "move" ? (undoing ? record.source.before : record.source.after) : null;
    });
  }

  async keepCopy(id: string): Promise<void> {
    await this.exclusive(async () => {
      const record = await this.load(id);
      if ((record.phase !== "prepared" && record.phase !== "destination-written")
        || await this.files.read(record.destinationPath) !== record.destinationText
        || (record.operation === "move" && await this.files.read(record.source.path) === record.source.after)) {
        throw new Error("Review this transfer manually; files were not changed.");
      }
      await this.checkpoint(record, "kept-copy");
      await this.retireIfUnused(id);
    });
  }
}
