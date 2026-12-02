import { fingerprintBody } from "./storageFingerprint";

export interface TransferNoteChange { path: string; before: string; after: string }

export interface TransferRequest {
  operationId: string;
  operation: "copy" | "move";
  format: "arbor" | "markdown";
  source: TransferNoteChange;
  destinationPath: string;
  destinationText: string;
  confirmedLinks: TransferNoteChange[];
  unresolvedLinks: string[];
}

const phases = ["prepared", "destination-written", "source-written", "links-pending", "complete",
  "undo-prepared", "undo-links-restored", "undo-source-restored", "undo-destination-trashed", "undone", "kept-copy"] as const;
export type TransferPhase = typeof phases[number];

export interface TransferJournal extends TransferRequest {
  version: 1;
  phase: TransferPhase;
  appliedLinks: string[];
  pendingLink?: string;
}

export interface TransferLinkReview {
  operationId: string;
  path: string;
  unresolvedLinks: string[];
}

export interface TransferJournalPort {
  read(id: string): Promise<TransferJournal | null>;
  put(record: TransferJournal): Promise<void>;
  retire(id: string): Promise<void>;
  scan(): Promise<{ records: TransferJournal[]; invalid: string[]; unresolved: TransferLinkReview[] }>;
}

interface JournalAdapter {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  list(path: string): Promise<{ files: string[] }>;
  read(path: string): Promise<string>;
  write(path: string, value: string): Promise<void>;
  remove(path: string): Promise<void>;
}

const operationIdPattern = /^[a-zA-Z0-9_-]+$/;
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : null;

export function isTransferNotePath(path: unknown): path is string {
  return typeof path === "string" && /\.md$/i.test(path) && !/[\r\n\0?#|:[\]\\]/.test(path)
    && path.split("/").every(part => !!part && part !== "." && part !== "..");
}

function isChange(value: unknown): value is TransferNoteChange {
  const entry = object(value);
  return !!entry && isTransferNotePath(entry.path) && typeof entry.before === "string" && typeof entry.after === "string";
}

export function isTransferJournal(value: unknown): value is TransferJournal {
  const entry = object(value);
  if (!entry || entry.version !== 1 || typeof entry.operationId !== "string" || !operationIdPattern.test(entry.operationId)
    || !phases.some(phase => phase === entry.phase) || (entry.operation !== "move" && entry.operation !== "copy")
    || (entry.format !== "arbor" && entry.format !== "markdown") || !isChange(entry.source)
    || !isTransferNotePath(entry.destinationPath) || entry.destinationPath === entry.source.path
    || typeof entry.destinationText !== "string" || !Array.isArray(entry.confirmedLinks) || !entry.confirmedLinks.every(isChange)
    || !isStringList(entry.appliedLinks) || !isStringList(entry.unresolvedLinks) || !entry.unresolvedLinks.every(isTransferNotePath)) return false;
  const links = new Set(entry.confirmedLinks.map(link => link.path));
  return links.size === entry.confirmedLinks.length && !links.has(entry.source.path) && !links.has(entry.destinationPath)
    && entry.appliedLinks.every(path => links.has(path)) && (entry.pendingLink === undefined
      || (typeof entry.pendingLink === "string" && links.has(entry.pendingLink)))
    && (entry.operation === "move" ? entry.source.before !== entry.source.after
      : entry.source.before === entry.source.after && !links.size);
}

export function isTerminalTransfer(phase: TransferPhase): boolean {
  return phase === "complete" || phase === "undone" || phase === "kept-copy";
}

export class TransferJournalStore implements TransferJournalPort {
  constructor(private readonly adapter: JournalAdapter, private readonly directory: string) {}

  private async latest(id: string): Promise<{ revision: number; record: TransferJournal } | null> {
    if (!operationIdPattern.test(id)) throw new Error("Invalid transfer ID.");
    let latest: { revision: number; record: TransferJournal } | null = null;
    for (const slot of [0, 1]) {
      const path = `${this.directory}/${id}.${slot}.json`;
      if (!await this.adapter.exists(path)) continue;
      const envelope = object(JSON.parse(await this.adapter.read(path)) as unknown);
      const revision = envelope?.revision;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || revision % 2 !== slot
        || !isTransferJournal(envelope?.record) || envelope.record.operationId !== id
        || envelope.checksum !== fingerprintBody(JSON.stringify({ revision, record: envelope.record }))) {
        throw new Error(`Unknown or damaged Arbor transfer journal: ${path}`);
      }
      if (!latest || latest.revision < revision) latest = { revision, record: envelope.record };
    }
    return latest;
  }

  async read(id: string): Promise<TransferJournal | null> { return (await this.latest(id))?.record ?? null; }

  async put(record: TransferJournal): Promise<void> {
    if (!isTransferJournal(record)) throw new Error("Invalid branch transfer journal.");
    if (!await this.adapter.exists(this.directory)) await this.adapter.mkdir(this.directory);
    const revision = ((await this.latest(record.operationId))?.revision ?? -1) + 1;
    // Alternate checked slots so a torn write cannot erase the last durable checkpoint.
    const path = `${this.directory}/${record.operationId}.${revision % 2}.json`;
    const data = { revision, record };
    const expected = JSON.stringify({ ...data, checksum: fingerprintBody(JSON.stringify(data)) });
    await this.adapter.write(path, expected);
    if (await this.adapter.read(path) !== expected) throw new Error(`Could not verify the transfer journal: ${path}`);
  }

  async retire(id: string): Promise<void> {
    const latest = await this.latest(id).catch(() => null);
    if (!latest || !isTerminalTransfer(latest.record.phase)) return;
    const { record, revision } = latest;
    if (record.phase === "complete" && record.unresolvedLinks.length) {
      const path = `${this.directory}/${id}.links.json`;
      const summary = JSON.stringify({ version: 1, path: record.destinationPath, unresolvedLinks: record.unresolvedLinks });
      await this.adapter.write(path, summary);
      if (await this.adapter.read(path) !== summary) throw new Error(`Could not verify the transfer link review: ${path}`);
    }
    // Removing the older slot first prevents a crash from bringing back a pending phase.
    for (const slot of [1 - revision % 2, revision % 2]) {
      const path = `${this.directory}/${id}.${slot}.json`;
      if (await this.adapter.exists(path)) await this.adapter.remove(path);
    }
  }

  async scan(): Promise<Awaited<ReturnType<TransferJournalPort["scan"]>>> {
    const records: TransferJournal[] = [], invalid: string[] = [];
    const unresolved: TransferLinkReview[] = [];
    if (!await this.adapter.exists(this.directory)) return { records, invalid, unresolved };
    const { files } = await this.adapter.list(this.directory);
    const ids = new Set(files.flatMap(path => {
      const match = /(?:^|\/)([a-zA-Z0-9_-]+)\.[01]\.json$/.exec(path);
      return match ? [match[1]] : [];
    }));
    for (const id of ids) {
      try { const record = await this.read(id); if (record) records.push(record); }
      catch { invalid.push(id); }
    }
    for (const file of files) {
      const match = /(?:^|\/)([a-zA-Z0-9_-]+)\.links\.json$/.exec(file);
      if (!match || ids.has(match[1])) continue;
      try {
        const summary = object(JSON.parse(await this.adapter.read(file)) as unknown);
        if (summary?.version !== 1 || !isTransferNotePath(summary.path)
          || !isStringList(summary.unresolvedLinks) || !summary.unresolvedLinks.every(isTransferNotePath)) throw new Error("Invalid link review.");
        unresolved.push({ operationId: match[1], path: summary.path, unresolvedLinks: summary.unresolvedLinks });
      } catch { invalid.push(match[1]); }
    }
    return { records, invalid, unresolved };
  }
}
