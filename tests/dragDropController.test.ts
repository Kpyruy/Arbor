import { describe, expect, it, vi } from "vitest";
import { getChildren } from "../src/model/tree";
import type { BranchTreeMetadata, BranchTreeMutationResult } from "../src/types";
import { DragDropController } from "../src/view/branch/DragDropController";
import { fixtureLoaded, fixtureSettings } from "./helpers/arborFixtures";

function controllerForTree() {
  const state = fixtureLoaded();
  const requestRender = vi.fn();
  const controller = new DragDropController({
    read: { getState: () => state, getSettings: fixtureSettings, getMode: () => "editor", getFilePath: () => "fixture.md" },
    getDocument: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Document),
    getRoot: () => ({ querySelectorAll: () => [], createEl: () => ({ remove() {} }) } as unknown as HTMLElement),
    getStage: () => null,
    getColumn: (key) => {
      if (key === "root") {
        return { key, label: "Root", parentId: null, blocks: getChildren(state.metadata, null) };
      }
      if (key === "depth-1") {
        return { key, label: "Root children", parentId: "root", blocks: getChildren(state.metadata, "root") };
      }
      return null;
    },
    usesTouchControls: () => false,
    isEditing: () => false,
    move: async (_label, mutate) => { state.metadata = mutate(state.metadata)?.metadata ?? state.metadata; },
    requestRender
  });
  return { controller, requestRender, state };
}

function startDrag(controller: DragDropController, blockId: string) {
  const payload = new Map<string, string>();
  const transfer = { types: ["application/x-arbor-card-move", "text/plain"], setData: (type: string, value: string) => payload.set(type, value),
    getData: (type: string) => payload.get(type) ?? "", setDragImage() {} };
  const card = { dataset: { blockId, columnKey: "depth-1", blockIndex: "0" }, addClass() {} };
  controller.handleCardDragStart({ currentTarget: card, target: card, dataTransfer: transfer } as unknown as DragEvent);
  return transfer;
}

function targetEvent(blockId: string, transfer: ReturnType<typeof startDrag>, clientY: number) {
  const attributes = new Map<string, string>();
  const preventDefault = vi.fn();
  const event = {
    currentTarget: {
      dataset: { blockId }, getBoundingClientRect: () => ({ top: 0, height: 20 }),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name)
    },
    dataTransfer: transfer, clientY, stopPropagation() {}, preventDefault
  } as unknown as DragEvent;
  return { event, attributes, preventDefault };
}

describe("DragDropController", () => {
  it("does not infer a card movement from ID-looking external text", async () => {
    const { controller, state } = controllerForTree();
    const before = JSON.stringify(state.metadata);
    const preventDefault = vi.fn();
    controller.handleCardDragOver({
      currentTarget: { dataset: { columnKey: "depth-1", blockIndex: "1" }, getBoundingClientRect: () => ({ top: 0, height: 20 }) },
      dataTransfer: { types: ["text/plain"], getData: () => "first" },
      clientY: 0, preventDefault
    } as unknown as DragEvent);
    await controller.applyDrop({ key: "depth-1", label: "Root children", parentId: "root", blocks: [] });
    expect(JSON.stringify(state.metadata)).toBe(before);
    expect(controller.getDragState()).toBeNull();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("leaves link dragging native without starting a card move", () => {
    const { controller } = controllerForTree();
    const content = {};
    const anchor = {
      nodeType: 1,
      closest: (selector: string): unknown => selector === "a" ? anchor
        : selector.includes(".arbor-card-content") ? content : null
    };
    const addClass = vi.fn();
    const preventDefault = vi.fn();
    const card = {
      dataset: { blockId: "first", columnKey: "depth-1", blockIndex: "0" },
      contains: (node: unknown) => node === content,
      addClass
    };
    controller.handleCardDragStart({ currentTarget: card, target: anchor, preventDefault } as unknown as DragEvent);
    expect(controller.getDragState()).toBeNull();
    expect(addClass).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("moves a leaf to root children at index 1 through the real move mutation callback", async () => {
    const { controller, state } = controllerForTree();
    const transfer = startDrag(controller, "leaf");
    const target = targetEvent("second", transfer, 0);
    controller.handleCardDragOver(target.event);
    expect(target.attributes.get("data-arbor-card-drop")).toBe("top");
    await controller.handleCardDrop(target.event);

    expect(getChildren(state.metadata, "root").map((block) => block.id)).toEqual(["first", "leaf", "second"]);
    expect(state.metadata.blocks.find((block) => block.id === "leaf")?.parentId).toBe("root");
    expect(target.attributes.size).toBe(0);
  });

  it("does not accept self or descendant targets", async () => {
    const { controller, state } = controllerForTree();
    const before = state.metadata;
    for (const id of ["first", "leaf"]) {
      const target = targetEvent(id, startDrag(controller, "first"), 10);
      controller.handleCardDragOver(target.event);
      expect(target.preventDefault).not.toHaveBeenCalled();
      expect(target.attributes.size).toBe(0);
      await controller.handleCardDrop(target.event);
    }
    expect(state.metadata).toBe(before);
  });

  it("does not apply a marked target that was removed before drop", async () => {
    const { controller, state } = controllerForTree();
    const target = targetEvent("second", startDrag(controller, "first"), 10);
    controller.handleCardDragOver(target.event);
    expect(target.attributes.get("data-arbor-card-drop")).toBe("child");
    state.metadata.blocks = state.metadata.blocks.filter(block => block.id !== "second");
    const before = state.metadata;
    await controller.handleCardDrop(target.event);
    expect(state.metadata).toBe(before);
    expect(target.attributes.size).toBe(0);
  });

  it("refuses a drag from a textarea when it belongs to the actively edited card", () => {
    const { state } = controllerForTree();
    const controller = new DragDropController({
      read: { getState: () => state, getSettings: fixtureSettings, getMode: () => "editor", getFilePath: () => "fixture.md" },
      getDocument: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Document),
      getRoot: () => ({ querySelectorAll: () => [] } as unknown as HTMLElement),
      getStage: () => null,
      getColumn: () => ({ key: "root", label: "Root", parentId: null, blocks: getChildren(state.metadata, null) }),
      usesTouchControls: () => false,
      isEditing: (id) => id === "first",
      move: async () => {},
      requestRender: () => {}
    });
    const preventDefault = vi.fn();
    const textarea = { tagName: "TEXTAREA" } as unknown as EventTarget;
    const card = { dataset: { blockId: "first", columnKey: "root", blockIndex: "0" } } as unknown as HTMLElement;
    controller.handleCardDragStart({ currentTarget: card, target: textarea, preventDefault } as unknown as DragEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(controller.getDragState()).toBeNull();
  });

  it("cleans up the original document listener and stage state before the move callback", async () => {
    const state = fixtureLoaded();
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const document = { addEventListener, removeEventListener } as unknown as Document;
    const removeStageClass = vi.fn();
    const addSourceListener = vi.fn();
    const removeSourceListener = vi.fn();
    const stage = {
      addClass: vi.fn(),
      removeClass: removeStageClass,
      createDiv: () => ({ setCssProps: vi.fn(), createDiv: () => ({ appendChild: vi.fn(), getBoundingClientRect: () => ({ left: 0, top: 0 }), remove: vi.fn() }), remove: vi.fn() }),
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0 })
    } as unknown as HTMLElement;
    const card = {
      dataset: { blockId: "first", columnKey: "depth-1", blockIndex: "0" },
      addClass: vi.fn(),
      addEventListener: addSourceListener,
      removeEventListener: removeSourceListener,
      cloneNode: () => ({
        removeAttribute: vi.fn(),
        classList: { remove: vi.fn(), add: vi.fn() },
        dataset: {},
        setAttribute: vi.fn(),
        querySelectorAll: () => [],
        setCssProps: vi.fn(),
        remove: vi.fn(),
        draggable: false
      }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 120, height: 40 }),
      offsetWidth: 120
    } as unknown as HTMLElement;
    const root = {
      createEl: () => ({ remove: vi.fn(), width: 0, height: 0 }),
      querySelectorAll: () => [card]
    } as unknown as HTMLElement;
    Object.assign(card, { classList: { remove: vi.fn() } });
    let controller!: DragDropController;
    const move = vi.fn(async (
      _label: string,
      mutate: (tree: BranchTreeMetadata) => BranchTreeMutationResult | null
    ) => {
      expect(controller.getDragState()).toBeNull();
      expect(removeStageClass).toHaveBeenCalledWith("is-dragging");
      expect(removeSourceListener).toHaveBeenCalledWith("drag", addSourceListener.mock.calls[0][1]);
      mutate(state.metadata);
    });
    controller = new DragDropController({
      read: { getState: () => state, getSettings: fixtureSettings, getMode: () => "editor", getFilePath: () => "fixture.md" },
      getDocument: () => document,
      getRoot: () => root,
      getStage: () => stage,
      getColumn: (key) => key === "depth-1" ? { key, label: "Root children", parentId: "root", blocks: getChildren(state.metadata, "root") } : null,
      usesTouchControls: () => false,
      isEditing: () => false,
      move,
      requestRender: () => {}
    });
    const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "", getData: () => "first" };

    controller.handleCardDragStart({ currentTarget: card, target: card, dataTransfer, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as DragEvent);
    await controller.applyDrop({ key: "depth-1", label: "Root children", parentId: "root", blocks: [] });
    controller.reset();
    controller.reset();

    expect(addEventListener).toHaveBeenCalledWith("dragover", expect.any(Function));
    expect(addEventListener).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(removeEventListener).toHaveBeenLastCalledWith("dragover", addEventListener.mock.calls[0][1]);
    expect(removeStageClass).toHaveBeenCalledTimes(4);
    expect(move).toHaveBeenCalledOnce();
  });
});
