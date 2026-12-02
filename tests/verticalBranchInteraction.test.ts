import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";
import { loadImportedBranchDocument } from "../src/storage/reconcile";

beforeAll(loadIngestionView);
afterEach(() => vi.unstubAllGlobals());

it("keeps the editor layout independent of Overview, drafts and the default across reloads", async () => {
  const test = await ingestionHarness("editor", "vertical-top-down");
  const disk = async () => loadImportedBranchDocument(await test.app.vault.read()).metadata;
  const choose = async (label: string) => {
    const item = test.viewMenu().items.find(item => item.section === "Branch editor layout" && item.title === label);
    expect(item?.disabled).toBe(false);
    await item?.action();
    await test.view.renderNow();
  };
  try {
    test.view.editor.beginEditingBlock("first");
    test.view.editor.getSession()!.value = "Uncommitted draft";
    await test.view.renderNow();
    const textarea = test.card().querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.focus();
    textarea.setSelectionRange(2, 5);
    await choose("Vertical — root at bottom");
    expect(test.card().querySelector("textarea")).toBe(textarea);
    expect([textarea.value, textarea.selectionStart, textarea.selectionEnd]).toEqual(["Uncommitted draft", 2, 5]);
    expect((await disk()).blocks.find(block => block.id === "first")?.content).toBe("First");
    expect((await disk()).branchOrientation).toBe("vertical-bottom-up");
    expect(test.view.getOverviewOrientation()).toBe("vertical-top-down");
    await test.settingsTab.setControlValue("branchOrientation", "vertical-top-down");
    expect(test.settings.branchOrientation).toBe("vertical-top-down");
    expect(test.root.classList.contains("is-bottom-up-branch")).toBe(true);
    await test.view.onLoadFile(test.view.file!);
    await test.view.renderNow();
    expect(test.root.classList.contains("is-bottom-up-branch")).toBe(true);
    await choose("Use default");
    expect((await disk()).branchOrientation).toBeUndefined();
    expect(test.root.classList.contains("is-vertical-branch")).toBe(true);
    expect(test.root.classList.contains("is-bottom-up-branch")).toBe(false);
    expect(test.view.getOverviewOrientation()).toBe("vertical-top-down");
  } finally { await test.view.onClose(); }
});

it.each([
  ["vertical-bottom-up", "ArrowUp", "ArrowDown"],
  ["vertical-top-down", "ArrowDown", "ArrowUp"]
] as const)("navigates depth in %s and siblings in visual RTL order", async (orientation, child, parent) => {
  const test = await ingestionHarness();
  test.settings.branchOrientation = orientation;
  test.settings.layoutDirection = "rtl";
  const viewport = test.root.querySelector<HTMLElement>(".arbor-columns-viewport")!;
  const press = (key: string, options: KeyboardEventInit = {}) => {
    const event = new test.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    viewport.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const selected = () => test.view.documentController.getState()?.selectedBlockId;
  try {
    test.view.selectBlock("root");
    expect(press(child, { isComposing: true })).toBe(false);
    expect(selected()).toBe("root");
    expect(press(child)).toBe(true);
    expect(selected()).toBe("first");
    expect(press("ArrowLeft")).toBe(true);
    expect(selected()).toBe("second");
    expect(press(parent)).toBe(true);
    expect(selected()).toBe("root");
    expect(press(child, { ctrlKey: true })).toBe(true);
    await test.settle();
    expect(test.view.documentController.getState()?.metadata.blocks.find(block => block.id === selected())?.parentId).toBe("root");
    expect(test.writes).toHaveLength(1);
  } finally { await test.view.onClose(); }
});

it("routes vertical wheel by row Y, leaving canvas and horizontal trackpad scrolling native", async () => {
  const test = await ingestionHarness();
  test.settings.branchOrientation = "vertical-top-down";
  const viewport = test.root.querySelector<HTMLElement>(".arbor-columns-viewport")!;
  const rows = Array.from(viewport.querySelectorAll<HTMLElement>(".arbor-column"));
  rows.forEach((row, i) => { row.getBoundingClientRect = () => new test.win.DOMRect(80, 90 + 130 * i, 600, 100); });
  const wheel = (y: number, xDelta = 0) => {
    const event = new test.win.WheelEvent("wheel", { deltaY: 80, deltaX: xDelta, bubbles: true, cancelable: true });
    // The test DOM does not implement coordinates on WheelEvent.
    Object.defineProperties(event, { clientX: { value: 100 }, clientY: { value: y } });
    viewport.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    expect(wheel(200)).toBe(false);
    expect(wheel(240, 120)).toBe(false);
    expect(wheel(240)).toBe(true);
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("second");
  } finally { await test.view.onClose(); }
});

it.each([["ltr", 185, "left"], ["rtl", 415, "right"]] as const)("moves a branch before a card using the physical %s row edge", async (direction, x, edge) => {
  const test = await ingestionHarness();
  test.settings.branchOrientation = "vertical-top-down";
  test.settings.layoutDirection = direction;
  const target = test.card("second");
  target.getBoundingClientRect = () => new test.win.DOMRect(180, 270, 240, 120);
  const data = test.transfer();
  const drag = (name: string) => new test.win.DragEvent(name, {
    clientX: x, clientY: 330, dataTransfer: data as unknown as DataTransfer, bubbles: true, cancelable: true
  });
  try {
    test.card("leaf").dispatchEvent(drag("dragstart"));
    target.dispatchEvent(drag("dragover"));
    expect(target.dataset.arborCardDrop).toBe(edge);
    target.dispatchEvent(drag("drop"));
    await test.settle();
    const blocks = test.view.documentController.getState()!.metadata.blocks;
    expect(blocks.find(block => block.id === "leaf")).toMatchObject({ parentId: "root", order: 1 });
    expect(blocks.find(block => block.id === "second")?.order).toBe(2);
    expect(test.writes).toHaveLength(1);
  } finally { await test.view.onClose(); }
});

it("places image drop options on the branch orientation and creates a child", async () => {
  const test = await ingestionHarness();
  test.settings.branchOrientation = "vertical-bottom-up";
  const card = test.card();
  card.getBoundingClientRect = () => new test.win.DOMRect(180, 270, 240, 120);
  const data = test.transfer("", "Files");
  data.files.push(new test.win.File(["image"], "sample.png", { type: "image/png" }));
  try {
    card.dispatchEvent(test.event("dragover", data));
    const options = test.root.querySelector<HTMLElement>(".arbor-content-drop-options")!;
    expect(options.dataset.orientation).toBe("vertical-bottom-up");
    options.querySelector<HTMLElement>('[data-new-block-kind="child"]')!.dispatchEvent(test.event("drop", data));
    await test.settle();
    const imported = test.view.documentController.getState()?.metadata.blocks.find(block => block.content === "![[sample.png]]");
    expect(imported?.parentId).toBe("first");
    expect(test.attachments).toEqual(["sample.png"]);
  } finally { await test.view.onClose(); }
});
