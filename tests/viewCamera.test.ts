import { afterEach, describe, expect, it, vi } from "vitest";
import { BranchViewportController } from "../src/view/branch/BranchViewportController";
import { OverviewViewportController } from "../src/view/overview/OverviewViewportController";
import type { EditingSession } from "../src/view/state/viewTypes";
import { fixtureLoaded, fixtureSettings } from "./helpers/arborFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function overviewCamera(zoom = 1) {
  const scrollTo = vi.fn();
  const viewport = {
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: 800,
    clientHeight: 600,
    scrollWidth: 1600,
    scrollHeight: 1200,
    scrollTo
  } as unknown as HTMLElement;
  const scene = { offsetLeft: 0, offsetTop: 0 } as HTMLElement;
  const camera = new OverviewViewportController({
    getElements: () => ({ viewport, scene, surface: null }),
    getZoom: () => zoom
  });
  return { camera, scrollTo, viewport };
}

describe("OverviewViewportController", () => {
  it("retains a preserved position until a replacement viewport can restore it", () => {
    let viewport: HTMLElement | null = {
      scrollLeft: 120,
      scrollTop: 240,
      clientWidth: 800,
      clientHeight: 600,
      scrollWidth: 1600,
      scrollHeight: 1200,
      scrollTo: vi.fn()
    } as unknown as HTMLElement;
    const camera = new OverviewViewportController({
      getElements: () => ({ viewport, scene: null, surface: null }),
      getZoom: () => 1
    });

    camera.preserve();
    viewport = null;
    camera.restore();
    const replacementScrollTo = vi.fn();
    const replacement = {
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 800,
      clientHeight: 600,
      scrollWidth: 1600,
      scrollHeight: 1200,
      scrollTo: replacementScrollTo
    } as unknown as HTMLElement;
    viewport = replacement;

    camera.restore();

    expect(replacementScrollTo).toHaveBeenCalledWith({ left: 120, top: 240, behavior: "auto" });
  });

  it("does not move a camera for an already visible card", () => {
    const { camera, scrollTo } = overviewCamera();
    const card = { offsetLeft: 100, offsetTop: 100, offsetWidth: 300, offsetHeight: 200 } as HTMLElement;

    camera.revealOverviewSelectedCard(card);

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("reveals a card below the safe viewport padding", () => {
    const { camera, scrollTo } = overviewCamera();
    const card = { offsetLeft: 200, offsetTop: 900, offsetWidth: 300, offsetHeight: 200 } as HTMLElement;

    camera.revealOverviewSelectedCard(card);

    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 536, behavior: "smooth" });
  });

  it("uses zoomed screen geometry without changing card layout dimensions", () => {
    const { camera, scrollTo } = overviewCamera(0.25);
    const card = { offsetLeft: 200, offsetTop: 900, offsetWidth: 300, offsetHeight: 200 } as HTMLElement;

    camera.revealOverviewSelectedCard(card);

    expect(card.offsetWidth).toBe(300);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps an oversized editing card's top accessible on repeated reveals", () => {
    const { camera, scrollTo, viewport } = overviewCamera();
    const card = { offsetLeft: 100, offsetTop: 100, offsetWidth: 300, offsetHeight: 1000,
      classList: { contains: (name: string) => name === "is-editing" } } as unknown as HTMLElement;
    camera.revealOverviewSelectedCard(card);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 64, behavior: "smooth" });
    viewport.scrollTop = 64;
    camera.revealOverviewSelectedCard(card);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 64, behavior: "smooth" });
  });

  it("discards an old orientation restore without consuming the next preserve", () => {
    const { camera, viewport, scrollTo } = overviewCamera();
    viewport.scrollLeft = 120;
    viewport.scrollTop = 240;
    camera.preserve();
    camera.discardPendingRestore();
    scrollTo.mockClear();
    camera.restore();
    expect(scrollTo).not.toHaveBeenCalled();
    viewport.scrollTop = 360;
    camera.preserve();
    viewport.scrollTop = 0;
    camera.restore();
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 120, top: 360, behavior: "auto" });
    scrollTo.mockClear();
    camera.restore();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

function branchCamera(elements: Partial<{
  root: HTMLElement;
  stage: HTMLElement | null;
  viewport: HTMLElement | null;
  columns: HTMLElement | null;
  previewContent: HTMLElement | null;
}>, session: EditingSession | null = null, activeZoom = false) {
  return new BranchViewportController({
    isActiveZoom: () => activeZoom,
    read: {
      getState: () => null,
      getSettings: fixtureSettings,
      getMode: () => "editor",
      getFilePath: () => ""
    },
    getElements: () => ({
      root: { win: window, querySelectorAll: () => [] } as unknown as HTMLElement,
      stage: null,
      viewport: null,
      columns: null,
      previewContent: null,
      ...elements
    }),
    getSession: () => session,
    isCompact: () => false,
    consumeAutofocus: () => {}
  });
}

describe("BranchViewportController", () => {
  it("centers active fit without queuing motion when reduced motion is requested", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("window", { requestAnimationFrame: (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; },
      cancelAnimationFrame: () => {}, matchMedia: () => ({ matches: true }) });
    const viewport = { win: window, scrollLeft: 0, clientWidth: 800, clientLeft: 0, scrollWidth: 2000,
      getBoundingClientRect: () => ({ left: 0 }), classList: { remove: () => {} } } as unknown as HTMLElement;
    const card = { getBoundingClientRect: () => ({ left: 950, width: 100 }) } as unknown as HTMLElement;
    const camera = branchCamera({ viewport });
    camera.centerActiveTarget(card, viewport, false);
    expect(viewport.scrollLeft).toBe(600);
    expect(frames).toHaveLength(0);
    camera.reset();
  });

  it("leaves horizontal camera ownership to active fit while retaining selection focus", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("window", {
      requestAnimationFrame: (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; },
      cancelAnimationFrame: (key: number) => frames.delete(key),
      matchMedia: () => ({ matches: true })
    });
    let focused = false;
    const card = { focus: () => { focused = true; }, querySelector: () => null,
      getBoundingClientRect: () => ({ left: 900, right: 1000 }) } as unknown as HTMLElement;
    const viewport = { scrollLeft: 0, clientWidth: 800, scrollWidth: 2000, classList: { remove: () => {} },
      getBoundingClientRect: () => ({ left: 0, right: 800 }) } as unknown as HTMLElement;
    const columns = { querySelector: () => card, setCssProps: () => {} } as unknown as HTMLElement;
    const camera = branchCamera({ viewport, columns }, null, true);
    camera.applyPendingFocusAndScroll({ focusBlockId: "first", scrollBlockId: "first", snap: false, preservedSceneWidth: 2000 });
    for (const [key, cb] of [...frames]) { frames.delete(key); cb(performance.now()); }
    for (const [key, cb] of [...frames]) { frames.delete(key); cb(performance.now() + 1000); }
    expect(focused).toBe(true);
    expect(viewport.scrollLeft).toBe(0);
    camera.reset();
  });

  it("does not restart an identical in-flight horizontal destination on a refit", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("window", {
      requestAnimationFrame: (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; },
      cancelAnimationFrame: (key: number) => frames.delete(key),
      matchMedia: () => ({ matches: false }), performance
    });
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const viewport = { win: window, scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientLeft: 0, scrollWidth: 2000,
      clientHeight: 450, scrollHeight: 450, getBoundingClientRect: () => ({ left: 0 }),
      classList: { remove: () => {} } } as unknown as HTMLElement;
    const card = { getBoundingClientRect: () => ({ left: 950 - viewport.scrollLeft, width: 100 }) } as unknown as HTMLElement;
    const camera = branchCamera({ viewport });
    camera.centerActiveTarget(card, viewport, false);
    clock = 100;
    for (const [key, cb] of [...frames]) { frames.delete(key); cb(clock); }
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    camera.centerActiveTarget(card, viewport, false);
    clock = 320;
    for (const [key, cb] of [...frames]) { frames.delete(key); cb(clock); }
    expect(viewport.scrollLeft).toBe(600);
    camera.reset();
  });

  it("snaps layout compensation for an unchanged ancestor during child selection", () => {
    vi.stubGlobal("HTMLElement", class {});
    const state = fixtureLoaded();
    state.selectedBlockId = "first";
    let ancestorTop = 20;
    const classes = new Set<string>();
    const ancestorProps: Record<string, string>[] = [];
    const list = {
      classList: { contains: (name: string) => classes.has(name), add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
      setCssProps: (props: Record<string, string>) => ancestorProps.push(props),
      getBoundingClientRect: () => ({ top: ancestorTop })
    } as unknown as HTMLElement;
    const parent = {
      dataset: { blockId: "root" }, offsetHeight: 80, get offsetTop() { return ancestorTop; }, offsetParent: null,
      classList: { contains: () => false }
    } as unknown as HTMLElement;
    const column = {
      dataset: { columnDepth: "0" }, querySelector: (selector: string) => selector === ".arbor-card-list" ? list : parent,
      querySelectorAll: () => [parent]
    } as unknown as HTMLElement;
    const columns = { querySelectorAll: () => [column], getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement;
    const viewport = { clientHeight: 600, getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement;
    const readClasses: string[][] = [];
    list.getBoundingClientRect = () => { readClasses.push([...classes]); return { top: 0 } as DOMRect; };
    const camera = new BranchViewportController({
      read: { getState: () => state, getSettings: fixtureSettings, getMode: () => "editor", getFilePath: () => "fixture.md" },
      getElements: () => ({ root: columns, columns, viewport, stage: null, previewContent: null }),
      getSession: () => null, isCompact: () => false, consumeAutofocus: () => {}
    });
    camera.alignColumnsToActivePath();
    state.selectedBlockId = "second";
    ancestorTop = 170;
    camera.alignColumnsToActivePath();
    expect(ancestorProps.at(-1)).toEqual({ "--arbor-card-list-offset-y": "54px" });
    expect(readClasses.some(names => names.includes("is-alignment-stable"))).toBe(true);
    expect(classes.has("is-alignment-stable")).toBe(false);
  });
  it("cancels an earlier horizontal animation before starting a new one", () => {
    let nextFrame = 1;
    const cancelAnimationFrame = vi.fn();
    vi.stubGlobal("window", {
      requestAnimationFrame: vi.fn(() => nextFrame++),
      cancelAnimationFrame, performance
    });
    const viewport = {
      win: window,
      scrollLeft: 0,
      scrollTop: 0,
      clientHeight: 450,
      scrollHeight: 450,
      clientWidth: 800,
      scrollWidth: 1600,
      getBoundingClientRect: () => ({ left: 0, right: 800 })
    } as unknown as HTMLElement;
    const card = {
      getBoundingClientRect: () => ({ left: 900, right: 1000 })
    } as HTMLElement;
    const camera = branchCamera({ viewport });

    camera.scrollCardIntoHorizontalView(card, viewport);
    camera.scrollCardIntoHorizontalView(card, viewport);

    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  });

  it("does not focus after reset cancels a pending focus frame", () => {
    const queued = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    const focus = vi.fn();
    vi.stubGlobal("window", {
      requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
        const frame = nextFrame++;
        queued.set(frame, callback);
        return frame;
      }),
      cancelAnimationFrame: vi.fn((frame: number) => queued.delete(frame))
    });
    const viewport = {
      focus,
      classList: { remove: vi.fn() }
    } as unknown as HTMLElement;
    const columns = {
      querySelector: () => null,
      setCssProps: vi.fn()
    } as unknown as HTMLElement;
    const camera = branchCamera({ viewport, columns });

    camera.applyPendingFocusAndScroll({
      focusBlockId: "block-1",
      scrollBlockId: null,
      snap: false,
      preservedSceneWidth: 0
    });
    camera.reset();
    queued.forEach((callback) => callback(0));

    expect(focus).not.toHaveBeenCalled();
  });

  it("prioritizes the preview editor and focuses it without scrolling", () => {
    const queued: FrameRequestCallback[] = [];
    const focus = vi.fn();
    const consumeAutofocus = vi.fn();
    const editor = {
      value: "preview text",
      focus,
      setSelectionRange: vi.fn()
    } as unknown as HTMLTextAreaElement;
    vi.stubGlobal("window", {
      requestAnimationFrame: vi.fn((next: FrameRequestCallback) => {
        queued.push(next);
        return 1;
      }),
      cancelAnimationFrame: vi.fn()
    });
    const viewport = { focus: vi.fn(), classList: { remove: vi.fn() } } as unknown as HTMLElement;
    const columns = {
      querySelector: vi.fn(() => null),
      setCssProps: vi.fn()
    } as unknown as HTMLElement;
    const previewContent = { querySelector: vi.fn(() => editor) } as unknown as HTMLElement;
    const session: EditingSession = {
      blockId: "block-1",
      originalContent: "preview text",
      value: "preview text",
      origin: "preview",
      autofocus: true
    };
    const camera = new BranchViewportController({
      read: { getState: () => null, getSettings: fixtureSettings, getMode: () => "editor", getFilePath: () => "" },
      getElements: () => ({ root: { win: window, querySelectorAll: () => [] } as unknown as HTMLElement, stage: null, viewport, columns, previewContent }),
      getSession: () => session,
      isCompact: () => false,
      consumeAutofocus
    });

    camera.applyPendingFocusAndScroll({ focusBlockId: session.blockId, scrollBlockId: null, snap: false, preservedSceneWidth: 0 });
    queued[0]?.(0);

    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(consumeAutofocus).toHaveBeenCalledWith(session);
  });

  it("aligns using root fallback nodes when direct viewport references are unavailable", () => {
    vi.stubGlobal("HTMLElement", class {});
    const state = fixtureLoaded();
    const setCssProps = vi.fn();
    const list = {
      classList: { contains: () => false },
      setCssProps
    } as unknown as HTMLElement;
    const card = {
      classList: { contains: (name: string) => name === "is-active" },
      dataset: { blockId: "root" },
      offsetHeight: 80,
      offsetTop: 20,
      offsetParent: null
    } as unknown as HTMLElement;
    const column = {
      dataset: { columnDepth: "0" },
      querySelector: (selector: string) => selector === ".arbor-card-list" ? list : card,
      querySelectorAll: () => [card]
    } as unknown as HTMLElement;
    const columns = {
      querySelectorAll: () => [column],
      getBoundingClientRect: () => ({ top: 0 })
    } as unknown as HTMLElement;
    const viewport = {
      clientHeight: 600,
      getBoundingClientRect: () => ({ top: 0 })
    } as unknown as HTMLElement;
    const root = {
      querySelector: (selector: string) => selector === ".arbor-columns-viewport" ? viewport : columns,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const camera = new BranchViewportController({
      read: {
        getState: () => state,
        getSettings: fixtureSettings,
        getMode: () => "editor",
        getFilePath: () => "fixture.md"
      },
      getElements: () => ({ root, stage: null, viewport: null, columns: null, previewContent: null }),
      getSession: () => null,
      isCompact: () => false,
      consumeAutofocus: () => {}
    });

    camera.alignColumnsToActivePath();

    expect(setCssProps).toHaveBeenCalledWith({ "--arbor-card-list-offset-y": "204px" });
  });

  it("does not release pointer capture again after lostpointercapture", () => {
    const releasePointerCapture = vi.fn();
    const viewport = {
      scrollLeft: 0,
      clientWidth: 800,
      scrollWidth: 1600,
      classList: { add: vi.fn(), remove: vi.fn() },
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture
    } as unknown as HTMLElement;
    const camera = branchCamera({ viewport });
    const pointer = { pointerId: 7, pointerType: "mouse", button: 0, clientX: 10, target: null } as unknown as PointerEvent;

    camera.handleViewportPointerDown(pointer, viewport);
    camera.handleViewportPointerCaptureLost(pointer, viewport);

    expect(releasePointerCapture).not.toHaveBeenCalled();
  });
});
