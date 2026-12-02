import { expect, it } from "vitest";
import type { TFile } from "obsidian";
import { buildBranchDocument } from "../src/storage/document";
import { linearizeTree } from "../src/storage/serializer";
import { DocumentController } from "../src/view/state/DocumentController";
import { createTemplateInsertion } from "../src/view/templates/templateInsertion";
import { captureTemplate } from "../src/model/branchTemplates";
import { BranchTemplateLibrary } from "../src/templates/BranchTemplateLibrary";
import { createEmptyTree, getChildren } from "../src/model/tree";
import { fixtureOutput, fixtureTree, deferred } from "./helpers/arborFixtures";

async function harness(tree = fixtureTree()) {
  const serialize = (metadata: typeof tree) => buildBranchDocument("", linearizeTree(metadata).body, metadata, fixtureOutput());
  const original = serialize(tree);
  const notes = new Map([["Destination.md", original], ["Other.md", serialize(fixtureTree())], ["Source.md", "untouched"]]);
  // eslint-disable-next-line obsidianmd/no-tfile-tfolder-cast -- document port uses TFile identity and path
  let file = { path: "Destination.md" } as unknown as TFile;
  const noop = () => undefined;
  let writes = 0;
  let pause: (() => Promise<void>) | undefined;
  const documents = new DocumentController({
    getFile: () => file,
    cachedRead: f => Promise.resolve(notes.get(f.path)!),
    process: (f, transform) => {
      const after = transform(notes.get(f.path)!);
      notes.set(f.path, after);
      writes++;
      return Promise.resolve(after);
    },
    markOwnWrite: noop, rememberManagedNote: noop, commitEditIfNeeded: () => pause?.() ?? Promise.resolve(),
    clearEditingSession: noop, beforeOverviewEditSave: noop, onMutationPrepared: noop, onSelectionRestored: noop,
    onEditedBlockSaved: noop, onProfileActivated: noop, requestRender: noop, notify: noop, reportError: noop
  });
  const load = async () => documents.replaceLoadedState((await documents.readLoadedFileState(file, "first")).state);
  await load();
  const library = new BranchTemplateLibrary(undefined, () => Promise.resolve());
  await library.save(captureTemplate(fixtureTree(), "first", "Source.md", { id: "saved", includeText: true }));
  let seq = 0;
  return {
    documents, library, notes, original, writes: () => writes,
    insertion: (anchor: string | null) => createTemplateInsertion(documents, library, anchor, () => `insert-${++seq}`)!,
    setPause: (block: () => Promise<void>) => { pause = block; },
    async switchNote() {
      // eslint-disable-next-line obsidianmd/no-tfile-tfolder-cast -- document port uses TFile identity and path
      file = { path: "Other.md" } as unknown as TFile;
      await load();
    }
  };
}

it("inserts twice with independent IDs, one undo per insertion, and no source or profile edit", async () => {
  const qa = await harness();
  const first = qa.insertion("first");
  await first.insert("saved", "child");
  const afterFirst = qa.notes.get("Destination.md");
  await qa.insertion("first").insert("saved", "sibling");
  const tree = qa.documents.getState()!.metadata;
  expect(getChildren(tree, "first").map(b => b.id)).toEqual(["leaf", "insert-1"]);
  expect(getChildren(tree, "root").map(b => b.id)).toEqual(["first", "insert-3", "second"]);
  expect(new Set(tree.blocks.map(b => b.id)).size).toBe(8);
  expect(qa.documents.getState()?.outputState).toEqual(fixtureOutput());
  expect(qa.writes()).toBe(2);
  await qa.documents.undo();
  expect(qa.notes.get("Destination.md")).toBe(afterFirst);
  await qa.documents.undo();
  expect(qa.notes.get("Destination.md")).toBe(qa.original);
  expect(qa.notes.get("Source.md")).toBe("untouched");
});

it("refuses insertion if the pane switches notes during the editor save gate", async () => {
  const qa = await harness();
  const gate = deferred<void>();
  qa.setPause(() => gate.promise);
  const pending = qa.insertion("first").insert("saved", "child");
  await qa.switchNote();
  gate.resolve();
  await expect(pending).rejects.toThrow(/closed or reloaded/);
  expect(qa.writes()).toBe(0);
});

it("offers only a root for an empty tree and never inserts a deleted template", async () => {
  const qa = await harness(createEmptyTree());
  const action = qa.insertion(null);
  expect(action.targets.map(target => target.id)).toEqual(["root"]);
  await qa.library.remove("saved");
  await expect(action.insert("saved", "root")).rejects.toThrow(/no longer exists/i);
  expect(qa.writes()).toBe(0);
  await action.insert("thesis-outline", "root");
  expect(getChildren(qa.documents.getState()!.metadata, null)[0]?.content).toBe("Thesis");
});
