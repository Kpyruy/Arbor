import { beforeAll, expect, it } from "vitest";
import { addChild } from "../src/model/tree";
import { BatchActionsController } from "../src/view/selection/BatchActionsController";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);

it("confirms the union of subtrees once and rejects newly attached descendants", async () => {
  const test = await ingestionHarness();
  const document = test.view.documentController;
  const shown: number[] = [];
  const notices: string[] = [];
  let addDescendant = true;
  const actions = new BatchActionsController({
    getState: () => document.getState(),
    mutateTree: (...args) => document.applyMutation(...args),
    mutateProfile: (...args) => document.applyOutputMutation(...args),
    confirmDelete: async count => {
      shown.push(count);
      if (addDescendant) await document.applyMutation("Another change", tree => addChild(tree, "first"));
      return true;
    },
    notify: message => notices.push(message),
    changed: () => undefined
  });
  try {
    const ids = ["first", "leaf", "second"];
    await actions.run("delete", ids, () => true, () => undefined);
    expect(shown).toEqual([3]);
    expect(test.writes).toHaveLength(1);
    expect(document.getState()?.metadata.blocks).toHaveLength(5);
    expect(notices[0]).toContain("selected branches changed");

    addDescendant = false;
    await actions.run("delete", ids, () => true, () => undefined);
    expect(shown).toEqual([3, 4]);
    expect(document.getState()?.metadata.blocks.map(block => block.id)).toEqual(["root"]);
    expect(test.writes).toHaveLength(2);
    await document.undo();
    expect(document.getState()?.metadata.blocks).toHaveLength(5);
  } finally { await test.view.onClose(); }
});
