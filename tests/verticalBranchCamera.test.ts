import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);
afterEach(() => vi.unstubAllGlobals());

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
