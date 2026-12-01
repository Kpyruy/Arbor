import { beforeAll, expect, it } from "vitest";
import { selectMarqueeCards } from "../src/view/selection/SelectionMarquee";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);

it.each([0.25, 1, 5])("uses real screen bounds at zoom ×%s, including for mirrored layouts", async zoom => {
  const test = await ingestionHarness("overview");
  try {
    const first = test.card("first"), second = test.card("second");
    first.getBoundingClientRect = () => new test.win.DOMRect(80, 20, 20 * zoom, 20 * zoom);
    second.getBoundingClientRect = () => new test.win.DOMRect(20, 20, 6 * zoom, 20 * zoom);
    const viewport = new test.win.DOMRect(50, 0, 100, 160);
    const selection = new test.win.DOMRect(0, 10, 90, 60);
    expect(selectMarqueeCards(selection, viewport, [first, second])).toEqual(["first"]);
  } finally { await test.view.onClose(); }
});

it("starts a rectangle only in selection mode and cancels without replacing taps", async () => {
  const test = await ingestionHarness("overview");
  const viewport = test.root.querySelector<HTMLElement>(".arbor-overview-viewport")!;
  const surface = test.view.overview.getElements().surface!;
  const view = test.view as typeof test.view & { startBlockSelection(): void };
  const pointer = (kind: string, x: number, y: number) => surface.dispatchEvent(new test.win.PointerEvent(kind, {
    bubbles: true, cancelable: true, pointerType: "mouse", pointerId: 1, button: 0, clientX: x, clientY: y
  }));
  try {
    pointer("pointerdown", 10, 90);
    expect(test.root.querySelector(".arbor-selection-marquee")).toBeNull();
    pointer("pointerup", 10, 90);
    view.startBlockSelection();
    test.card("second").click();
    pointer("pointerdown", 10, 90);
    pointer("pointermove", 130, 170);
    expect(test.root.querySelector(".arbor-selection-marquee")).not.toBeNull();
    pointer("pointercancel", 130, 170);
    expect(test.root.querySelector(".arbor-selection-marquee")).toBeNull();
    expect(test.card("second").classList.contains("is-batch-selected")).toBe(true);
    test.card("first").getBoundingClientRect = () => new test.win.DOMRect(40, 100, 30, 30);
    pointer("pointerdown", 10, 90);
    pointer("pointerup", 130, 170);
    expect(test.card("first").classList.contains("is-batch-selected")).toBe(true);
    expect(test.card("second").classList.contains("is-batch-selected")).toBe(false);
    viewport.dispatchEvent(new test.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(test.root.querySelector(".arbor-batch-actions")).toBeNull();
    expect(test.writes).toEqual([]);
  } finally { await test.view.onClose(); }
});
