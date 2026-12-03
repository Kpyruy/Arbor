import { beforeAll, expect, it } from "vitest";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";

beforeAll(loadIngestionView);

it("only shows mobile history controls when there is a jump to undo or revisit", async () => {
  const test = await ingestionHarness("editor", "horizontal", true);
  const history = test.root.querySelector<HTMLElement>(".arbor-navigation-history")!;
  const back = history.querySelector<HTMLButtonElement>('[data-history-direction="back"]')!;
  try {
    await test.view.renderNow();
    expect(history.hidden).toBe(true);
    test.root.querySelector<HTMLButtonElement>('[aria-label="Child block"]')!.click();
    await test.settle();
    expect(history.hidden).toBe(true);
    const anchor = test.card("leaf").querySelector("a")!;
    anchor.classList.remove("internal-link");
    anchor.setAttribute("href", "obsidian://arbor?file=Receiver.md&block=root");
    anchor.click();
    await test.settle();
    expect(history.hidden).toBe(false);
    expect(back.disabled).toBe(false);
    back.click();
    await test.settle();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("leaf");
    expect(history.hidden).toBe(false);
  } finally { await test.view.onClose(); }
});

it.each(["editor", "overview"] as const)("returns to the pre-search card and camera in %s without writing the note", async mode => {
  const test = await ingestionHarness(mode);
  test.win.matchMedia = () => ({ matches: true }) as MediaQueryList;
  const selector = mode === "editor" ? ".arbor-columns-viewport" : ".arbor-overview-viewport";
  const viewport = test.root.querySelector<HTMLElement>(selector)!;
  const stubScroll = (element: HTMLElement) => Object.assign(element, { scrollTo: ({ left, top }: ScrollToOptions) => {
    if (left !== undefined) element.scrollLeft = left;
    if (top !== undefined) element.scrollTop = top;
  } });
  stubScroll(viewport);
  const back = test.root.querySelector<HTMLButtonElement>('[data-history-direction="back"]')!;
  const forward = test.root.querySelector<HTMLButtonElement>('[data-history-direction="forward"]')!;
  const selection = () => test.view.documentController.getState()?.selectedBlockId;
  const shortcut = (key: string) => viewport.dispatchEvent(new test.win.KeyboardEvent("keydown", {
    key, altKey: true, bubbles: true, cancelable: true
  }));
  try {
    expect(test.root.querySelector<HTMLElement>(".arbor-navigation-history")?.hidden).toBe(true);
    expect(back.disabled).toBe(true);
    test.view.selectBlock("second");
    await test.view.renderNow();
    expect(back.disabled).toBe(true);
    viewport.scrollTo({ left: 140, top: 35 });
    const ancestor = test.root.querySelector<HTMLElement>('.arbor-card-list[data-parent-id=""]');
    if (ancestor) stubScroll(ancestor).scrollTop = 67;
    (test.view as typeof test.view & { openSearchOverlay(): void }).openSearchOverlay();
    await test.view.renderNow();
    const search = test.root.querySelector<HTMLInputElement>(".arbor-search-input")!;
    search.value = "Leaf";
    search.dispatchEvent(new test.win.Event("input", { bubbles: true }));
    await test.view.renderNow();
    test.root.querySelector<HTMLButtonElement>(".arbor-search-result")!.click();
    await test.settle();
    expect(selection()).toBe("leaf");
    expect(back.disabled).toBe(false);
    await test.view.renderNow();
    viewport.scrollTo({ left: 210, top: 54 });
    if (ancestor) ancestor.scrollTop = 0;
    shortcut("ArrowLeft");
    await test.settle();
    expect(selection()).toBe("second");
    expect(viewport.scrollLeft).toBe(140);
    expect(viewport.scrollTop).toBe(35);
    if (ancestor) expect(ancestor.scrollTop).toBe(67);
    expect(forward.disabled).toBe(false);
    shortcut("ArrowRight");
    await test.settle();
    expect(selection()).toBe("leaf");
    expect(viewport.scrollLeft).toBe(210);
    expect(test.writes).toEqual([]);
  } finally { await test.view.onClose(); }
});

it("records local card links and breadcrumbs but resets on a note reload", async () => {
  const test = await ingestionHarness();
  const back = test.root.querySelector<HTMLButtonElement>('[data-history-direction="back"]')!;
  try {
    const anchor = test.card("first").querySelector("a")!;
    anchor.classList.remove("internal-link");
    anchor.setAttribute("href", "obsidian://arbor?file=Receiver.md&block=leaf");
    anchor.click();
    await test.settle();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("leaf");
    expect(back.disabled).toBe(false);
    await test.view.renderNow();
    test.root.querySelector<HTMLButtonElement>('.arbor-breadcrumbs button[data-block-id="root"]')!.click();
    await test.settle();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("root");
    back.click();
    await test.settle();
    expect(test.view.documentController.getState()?.selectedBlockId).toBe("leaf");
    await test.view.onLoadFile(test.view.file!);
    expect(back.disabled).toBe(true);
    expect(test.writes).toEqual([]);
  } finally { await test.view.onClose(); }
});
