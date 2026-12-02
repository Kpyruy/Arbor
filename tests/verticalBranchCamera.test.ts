import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("interpolates sibling height on selection unless reduced motion is requested (%s)", async reducedMotion => {
  const test = await ingestionHarness();
  test.settings.branchOrientation = "vertical-top-down";
  test.win.matchMedia = () => ({ matches: reducedMotion }) as MediaQueryList;
  try {
    await test.view.renderNow();
    const tall = test.card("second");
    const row = tall.closest<HTMLElement>(".arbor-card-list")!;
    let midMotion: number | null = null;
    const frames: Keyframe[][] = [];
    const rowFrames: Keyframe[][] = [];
    const cancel = vi.fn(() => { midMotion = null; });
    tall.getBoundingClientRect = () => new test.win.DOMRect(400, 100, 300,
      midMotion ?? (tall.classList.contains("is-active") ? 520 : 120));
    tall.animate = (keyframes) => {
      frames.push(keyframes as Keyframe[]);
      return { cancel, finished: new Promise(() => {}) } as unknown as Animation;
    };
    row.getBoundingClientRect = () => new test.win.DOMRect(tall.classList.contains("is-active") ? 100 : 400, 100, 612, 520);
    row.animate = keyframes => {
      rowFrames.push(keyframes as Keyframe[]);
      return { cancel() {}, finished: new Promise(() => {}) } as unknown as Animation;
    };

    test.view.selectBlock("second");
    await test.view.renderNow();
    expect(tall.classList.contains("is-active")).toBe(true);
    if (reducedMotion) {
      expect(frames).toEqual([]);
      expect(rowFrames).toEqual([]);
      return;
    }

    expect(frames).toEqual([[expect.objectContaining({ height: "120px" }), expect.objectContaining({ height: "520px" })]]);
    expect(rowFrames).toEqual([[{ translate: "300px" }, { translate: "0px" }]]);
    midMotion = 260;
    test.view.selectBlock("first");
    await test.view.renderNow();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(frames.at(-1)).toEqual([expect.objectContaining({ height: "260px" }), expect.objectContaining({ height: "120px" })]);
  } finally { await test.view.onClose(); }
});

async function fixture() {
  const test = await ingestionHarness();
  test.settings.branchOrientation = "vertical-bottom-up";
  test.settings.activeCardHeightMode = "content";
  await test.view.renderNow();
  const viewport = test.root.querySelector<HTMLElement>(".arbor-columns-viewport")!;
  const card = test.card();
  Object.defineProperties(viewport, {
    clientWidth: { value: 648 }, clientHeight: { value: 400 },
    scrollWidth: { value: 2200 }, scrollHeight: { value: 3000 }
  });
  viewport.getBoundingClientRect = () => new test.win.DOMRect(0, 0, 648, 400);
  viewport.scrollLeft = 100;
  viewport.scrollTop = 500;
  let height = 120;
  let reflowTop = 0;
  const zoom = () => Number(test.root.style.getPropertyValue("--bw-zoom"));
  const measuredZoom = () => Number(card.closest<HTMLElement>(".arbor-column")?.style.getPropertyValue("--bw-zoom") || zoom());
  const cardHeight = () => height * zoom();
  Object.defineProperties(card, {
    offsetWidth: { get: () => 300 * measuredZoom() },
    offsetHeight: { get: () => height * measuredZoom() }
  });
  card.getBoundingClientRect = () => new test.win.DOMRect(
    330 * zoom() - viewport.scrollLeft,
    430 + reflowTop + 160 * zoom() - viewport.scrollTop,
    300 * zoom(), cardHeight()
  );
  const activeZoom = test.view.buildBlockMenu("first").items.find(item => item.title === "Active zoom")!;
  return { ...test, viewport, card, zoom, activeZoom,
    setHeight: (value: number) => { height = value; },
    shiftRow: (value: number) => { reflowTop = value; } };
}

it("fits and centers along both axes, then stops at 100% without losing a tall card's start", async () => {
  const test = await fixture();
  test.win.matchMedia = () => ({ matches: true }) as MediaQueryList;
  try {
    await test.activeZoom.action();
    await test.settle();
    expect(test.zoom()).toBe(2);
    const fit = test.card.getBoundingClientRect();
    expect(fit.left + fit.width / 2).toBeCloseTo(324);
    expect(fit.top + fit.height / 2).toBeCloseTo(200);
    test.setHeight(1400);
    const view = test.view as unknown as { activeZoom: { schedule(): void } };
    view.activeZoom.schedule();
    await test.settle();
    expect(test.zoom()).toBe(2);
    expect(test.card.getBoundingClientRect().top).toBeCloseTo(24);
    test.root.querySelector<HTMLButtonElement>(".arbor-active-zoom-exit")!.click();
    await test.settle();
    expect(test.zoom()).toBe(1);
    expect(test.card.getBoundingClientRect().top).toBeCloseTo(24);
    expect(test.writes).toEqual([]);
  } finally { await test.view.onClose(); }
});

it("keeps the active screen anchor when a preceding row grows on the owner window's frame", async () => {
  const test = await fixture();
  const observers = new Set<{ targets: Set<Element>; fire(): void }>();
  const nativeObserver = test.win.ResizeObserver;
  test.win.ResizeObserver = class {
    targets = new Set<Element>();
    constructor(private callback: ResizeObserverCallback) { observers.add(this); }
    observe(target: Element) { this.targets.add(target); }
    disconnect() { observers.delete(this); }
    fire() { this.callback([], this as unknown as ResizeObserver); }
  } as unknown as typeof ResizeObserver;
  test.win.matchMedia = () => ({ matches: true }) as MediaQueryList;
  try {
    await test.activeZoom.action();
    await test.settle();
    expect(test.card.getBoundingClientRect().top).toBe(80);
    test.win.matchMedia = () => ({ matches: false }) as MediaQueryList;
    const scrollBefore = test.viewport.scrollTop;
    test.shiftRow(150);
    const row = test.root.querySelector('.arbor-card[data-block-id="root"]')!.closest(".arbor-column")!;
    observers.forEach(observer => { if (observer.targets.has(row)) observer.fire(); });
    await test.settle();
    expect(test.viewport.scrollTop).toBe(scrollBefore + 150);
    expect(test.card.getBoundingClientRect().top).toBe(80);
  } finally {
    await test.view.onClose();
    test.win.ResizeObserver = nativeObserver;
  }
});
