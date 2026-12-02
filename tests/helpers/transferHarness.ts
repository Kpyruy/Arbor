import { buildBranchTransfer } from "../../src/model/branchTransfer";
import { BranchTransferCoordinator } from "../../src/storage/BranchTransferCoordinator";
import { isTerminalTransfer, type TransferJournal, type TransferLinkReview } from "../../src/storage/TransferJournal";
import { buildBranchDocument } from "../../src/storage/document";
import { loadImportedBranchDocument } from "../../src/storage/reconcile";
import { linearizeTree } from "../../src/storage/serializer";
import { fixtureOutput, fixtureTree } from "./arborFixtures";

export function transferHarness() {
  const tree = fixtureTree();
  const output = fixtureOutput();
  const render = (metadata: typeof tree) => buildBranchDocument("", linearizeTree(metadata).body, metadata, output);
  const sourceBefore = render(tree);
  const notes = new Map([["source.md", sourceBefore], ["links.md", "Before"]]);
  const records = new Map<string, TransferJournal>();
  const reviews = new Map<string, TransferLinkReview>();
  const hooks: { afterCreate?: () => void; beforeCheckpoint?: (phase: string) => void } = {};
  const recoverable = new Map<string, string>();
  const journal = {
    read: (id: string) => Promise.resolve(structuredClone(records.get(id) ?? null)),
    scan: () => Promise.resolve({ records: structuredClone([...records.values()]), invalid: [], unresolved: structuredClone([...reviews.values()]) }),
    retire: (id: string) => {
      const record = records.get(id);
      if (record && isTerminalTransfer(record.phase)) {
        if (record.phase === "complete" && record.unresolvedLinks.length) {
          reviews.set(id, { operationId: id, path: record.destinationPath, unresolvedLinks: [...record.unresolvedLinks] });
        }
        records.delete(id);
      }
      return Promise.resolve();
    },
    put: async (record: TransferJournal) => {
      await Promise.resolve();
      hooks.beforeCheckpoint?.(record.phase);
      records.set(record.operationId, structuredClone(record));
    }
  };
  const files = {
    read: (path: string) => Promise.resolve(notes.get(path) ?? null),
    create: async (path: string, text: string) => {
      await Promise.resolve();
      if (notes.has(path)) throw new Error("Name collision");
      notes.set(path, text);
      hooks.afterCreate?.();
    },
    replace: async (change: { path: string; before: string; after: string }) => {
      await Promise.resolve();
      if (notes.get(change.path) !== change.before) throw new Error(`${change.path} changed`);
      notes.set(change.path, change.after);
    },
    trash: async (path: string, expected: string) => {
      await Promise.resolve();
      if (notes.get(path) !== expected) throw new Error(`${path} changed`);
      recoverable.set(path, expected);
      notes.delete(path);
    }
  };
  const makeCoordinator = () => new BranchTransferCoordinator(files, journal);
  const prepare = (operation: "move" | "copy", approved = false) => {
    const before = notes.get("source.md")!;
    const currentTree = loadImportedBranchDocument(before).metadata;
    let counter = 0;
    const plan = buildBranchTransfer(currentTree, output, {
      operation, format: "arbor", rootId: "first", sourcePath: "source.md", destinationPath: "new.md"
    }, () => `id-${++counter}`);
    return {
      operationId: "transfer-first", operation, format: "arbor" as const,
      source: { path: "source.md", before, after: plan.sourceResult ? render(plan.sourceResult.metadata) : before },
      destinationPath: "new.md", destinationText: plan.destinationText,
      confirmedLinks: approved ? [{ path: "links.md", before: "Before", after: "After" }] : [], unresolvedLinks: []
    };
  };
  return { hooks, notes, records, recoverable, sourceBefore, prepare, makeCoordinator, coordinator: makeCoordinator() };
}
