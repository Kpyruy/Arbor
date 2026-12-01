import { beforeAll, expect, it, vi } from "vitest";
import { getChildren } from "../src/model/tree";
import { resolveOutputStates, getActiveOutputProfile } from "../src/outputProfiles";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);

it.each(["editor", "overview"] as const)("keeps the editor target when Ctrl-clicking cards in %s", async mode => {
  const test = await ingestionHarness(mode);
  try {
    const click = (id: string, ctrlKey = false) => test.card(id).dispatchEvent(new test.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey }));
    click("second", true);
    expect(test.card("first").classList.contains("is-batch-selected")).toBe(true);
    expect(test.card("second").classList.contains("is-batch-selected")).toBe(true);
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("first");
    click("second");
    expect(test.root.querySelector(".is-batch-selected")).toBeNull();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("second");
    expect(test.writes).toEqual([]);
  } finally { await test.view.onClose(); }
});

it("duplicates two subtrees with one durable write and one Undo", async () => {
  const test = await ingestionHarness("overview");
  try {
    test.card("second").dispatchEvent(new test.win.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    test.root.querySelector<HTMLButtonElement>('[data-batch-action="duplicate"]')!.click();
    await test.settle();
    const current = () => test.view.documentController.getState()!.metadata;
    expect(getChildren(current(), "root").map(block => block.content)).toEqual(["First", "First", "Second", "Second"]);
    expect(current().blocks).toHaveLength(7);
    expect(test.writes).toHaveLength(1);
    await test.view.undo();
    expect(current().blocks).toHaveLength(4);
    expect(test.writes).toHaveLength(2);
  } finally { await test.view.onClose(); }
});

it("applies a batch profile action to the exact selected cards", async () => {
  const test = await ingestionHarness("overview");
  try {
    test.card("second").dispatchEvent(new test.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    test.root.querySelector<HTMLButtonElement>('[data-batch-action="include"]')!.click();
    await test.settle();
    const { metadata, outputState } = test.view.documentController.getState()!;
    expect([...resolveOutputStates(metadata, getActiveOutputProfile(outputState))].map(([id, value]) => [id, value.included]))
      .toEqual([["root", false], ["first", true], ["leaf", false], ["second", true]]);
    expect(test.writes).toHaveLength(1);
  } finally { await test.view.onClose(); }
});

it("keeps the selection and writes nothing after a concurrent external edit", async () => {
  const test = await ingestionHarness("overview");
  const expectedError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    test.card("second").dispatchEvent(new test.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    const external = `${await test.app.vault.read()}\nExternal edit`;
    test.app.vault.process = async (_file, transform) => transform(external);
    test.root.querySelector<HTMLButtonElement>('[data-batch-action="duplicate"]')!.click();
    await test.settle();
    expect(test.view.documentController.getState()?.metadata.blocks).toHaveLength(4);
    expect(test.root.querySelectorAll(".is-batch-selected")).toHaveLength(2);
    expect(test.writes).toEqual([]);
    expect(test.notices.some(notice => notice.includes("changed on disk"))).toBe(true);
  } finally { expectedError.mockRestore(); await test.view.onClose(); }
});

it("moves the selected cards to the chosen root level and preserves descendants", async () => {
  const test = await ingestionHarness("overview");
  try {
    test.card("second").dispatchEvent(new test.win.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    test.root.querySelector<HTMLButtonElement>('[data-batch-action="move"]')!.click();
    Array.from(test.root.querySelectorAll("button")).find(button => button.textContent === "Top level")!.click();
    await test.settle();
    const tree = test.view.documentController.getState()!.metadata;
    expect(getChildren(tree, null).map(block => block.id)).toEqual(["root", "first", "second"]);
    expect(getChildren(tree, "first").map(block => block.id)).toEqual(["leaf"]);
    expect(test.writes).toHaveLength(1);
  } finally { await test.view.onClose(); }
});

it("a background click clears taps without leaving explicit Branch Editor selection mode", async () => {
  const test = await ingestionHarness();
  const view = test.view as typeof test.view & { startBlockSelection(): void };
  try {
    view.startBlockSelection();
    test.card("second").click();
    test.root.querySelector<HTMLElement>(".arbor-columns-viewport")!.click();
    expect(test.root.querySelector(".is-batch-selected")).toBeNull();
    expect(test.root.querySelector(".arbor-batch-actions")).not.toBeNull();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("first");
  } finally { await test.view.onClose(); }
});
