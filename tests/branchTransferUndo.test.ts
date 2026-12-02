import { expect, it } from "vitest";
import { transferHarness } from "./helpers/transferHarness";
import type { TFile } from "obsidian";
import { DocumentController } from "../src/view/state/DocumentController";
import { updateBlockContent } from "../src/model/tree";

it.each(["move", "copy"] as const)("undoes and redoes the entire %s, placing the old destination in recoverable trash", async operation => {
  const qa = transferHarness();
  const request = qa.prepare(operation, operation === "move");
  await qa.coordinator.execute(request);
  await qa.coordinator.undo(request.operationId);
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.notes.get("links.md")).toBe("Before");
  expect(qa.notes.has("new.md")).toBe(false);
  expect(qa.recoverable.get("new.md")).toBe(request.destinationText);
  await qa.coordinator.redo(request.operationId);
  expect(qa.notes.get("new.md")).toBe(request.destinationText);
  expect(qa.notes.get("source.md")).toBe(request.source.after);
  expect(qa.notes.get("links.md")).toBe(operation === "move" ? "After" : "Before");
});

it.each(["new.md", "source.md", "links.md"])("does not partly undo when %s changed", async path => {
  const qa = transferHarness();
  const request = qa.prepare("move", true);
  await qa.coordinator.execute(request);
  qa.notes.set(path, "External edit");
  const exact = [...qa.notes];
  await expect(qa.coordinator.undo(request.operationId)).rejects.toThrow(/changed/);
  expect([...qa.notes]).toEqual(exact);
  expect(qa.records.get(request.operationId)?.phase).toBe("complete");
});

function openSource(qa: ReturnType<typeof transferHarness>, afterSourceWrite?: () => void) {
  // eslint-disable-next-line obsidianmd/no-tfile-tfolder-cast -- lightweight test fixture
  const file = { path: "source.md" } as unknown as TFile;
  const noop = () => undefined;
  const documents = new DocumentController({
    getFile: () => file, cachedRead: () => Promise.resolve(qa.notes.get(file.path)!),
    process: async (_file, edit) => {
      await Promise.resolve();
      const next = edit(qa.notes.get(file.path)!);
      qa.notes.set(file.path, next);
      afterSourceWrite?.();
      return next;
    },
    transfers: () => qa.coordinator, markOwnWrite: noop, rememberManagedNote: noop,
    commitEditIfNeeded: () => Promise.resolve(), clearEditingSession: noop, beforeOverviewEditSave: noop,
    onMutationPrepared: noop, onSelectionRestored: noop, onEditedBlockSaved: noop, onProfileActivated: noop,
    requestRender: noop, notify: noop, reportError: noop
  });
  return documents.readLoadedFileState(file, "first").then(({ state }) => {
    documents.replaceLoadedState(state);
    return documents;
  });
}

it("does not undo a preceding edit across a Move whose source changed before a journal failure", async () => {
  const qa = transferHarness();
  const documents = await openSource(qa);
  await documents.applyMutation("Edit second", tree => ({ metadata: updateBlockContent(tree, "second", "Edited second"), selectedBlockId: "first" }));
  const request = qa.prepare("move", true);
  qa.hooks.beforeCheckpoint = phase => { if (phase === "source-written") throw new Error("Journal stopped"); };
  await expect(documents.applyBranchTransfer(request, "id-1")).rejects.toThrow("Journal stopped");
  await expect(documents.undo()).rejects.toThrow(/transfer.*expected state/i);
  expect(qa.notes.get("source.md")).toBe(request.source.after);
  expect(qa.notes.get("new.md")).toBe(request.destinationText);

  qa.hooks.beforeCheckpoint = undefined;
  await qa.coordinator.resume(request.operationId);
  await documents.undo();
  expect(qa.notes.get("source.md")).toBe(request.source.before);
  expect(qa.notes.has("new.md")).toBe(false);
  expect(qa.notes.get("source.md")).toContain("Edited second");
});

it("reconciles the open document when an interrupted Undo wrote the source but did not acknowledge it", async () => {
  const qa = transferHarness();
  let loseWriteAcknowledgement = false;
  const documents = await openSource(qa, () => {
    if (loseWriteAcknowledgement) throw new Error("Write acknowledgement lost");
  });
  const request = qa.prepare("move", true);
  await documents.applyBranchTransfer(request, "id-1");
  loseWriteAcknowledgement = true;
  await expect(documents.undo()).rejects.toThrow();
  expect(qa.notes.get("source.md")).toBe(request.source.before);
  expect(documents.getState()?.diskText).toBe(request.source.after);
  loseWriteAcknowledgement = false;
  await documents.tryResumeBranchTransfer(request.operationId, () => false);
  expect(documents.getState()?.diskText).toBe(request.source.before);
  await documents.redo();
  expect(qa.notes.get("new.md")).toBe(request.destinationText);
});

it.each(["undo", "redo"] as const)("resumes an interrupted %s, then traverses the same open history in both directions", async direction => {
  const qa = transferHarness();
  const documents = await openSource(qa);
  await documents.applyMutation("Edit second", tree => ({ metadata: updateBlockContent(tree, "second", "Edited second"), selectedBlockId: "first" }));
  const request = qa.prepare("move", true);
  await documents.applyBranchTransfer(request, "id-1");
  if (direction === "redo") await documents.undo();
  qa.hooks.beforeCheckpoint = phase => {
    if (phase === (direction === "undo" ? "undo-source-restored" : "source-written")) throw new Error("Interrupted");
  };
  await expect(documents[direction]()).rejects.toThrow("Interrupted");
  qa.hooks.beforeCheckpoint = undefined;

  if (direction === "redo") await expect(documents.undo()).rejects.toThrow(/interrupted branch transfer/);
  await expect(documents.tryResumeBranchTransfer(request.operationId, () => true)).rejects.toThrow(/finish the current edit/i);
  await documents.tryResumeBranchTransfer(request.operationId, () => false);
  const undone = () => {
    expect(qa.notes.get("source.md")).toBe(request.source.before);
    expect(qa.notes.get("links.md")).toBe("Before");
    expect(qa.notes.has("new.md")).toBe(false);
  };
  const redone = () => {
    expect(qa.notes.get("source.md")).toBe(request.source.after);
    expect(qa.notes.get("links.md")).toBe("After");
    expect(qa.notes.get("new.md")).toBe(request.destinationText);
  };
  if (direction === "undo") {
    undone();
    await documents.redo();
    redone();
  } else redone();
  await documents.undo();
  undone();
  await documents.undo();
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
});

it.each(["close", "replace redo"] as const)("retires a transfer only after dropping its history (%s)", async discard => {
  const qa = transferHarness();
  const documents = await openSource(qa);
  const request = qa.prepare("move", true);
  qa.notes.set("links.md", "Already edited");
  await documents.applyBranchTransfer(request, "id-1");
  await qa.coordinator.recover();
  expect(qa.records.get(request.operationId)?.phase).toBe("complete");

  if (discard === "close") documents.reset();
  else {
    await documents.undo();
    await qa.coordinator.recover();
    expect(qa.records.get(request.operationId)?.phase).toBe("undone");
    await documents.applyMutation("Edit second", tree => ({ metadata: updateBlockContent(tree, "second", "Edited second"), selectedBlockId: "first" }));
  }
  await qa.coordinator.recover();
  expect(qa.records.has(request.operationId)).toBe(false);
  const restarted = await qa.makeCoordinator().recover();
  expect(restarted.unresolved).toEqual(discard === "close"
    ? [{ operationId: request.operationId, path: "new.md", unresolvedLinks: ["links.md"] }] : []);
});
