import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ingestionHarness, loadIngestionView } from "./helpers/ingestionHarness";
import type { ViewShell } from "../src/view/chrome/ViewShell";
import { MobileViewportController } from "../src/view/chrome/MobileViewportController";

beforeAll(loadIngestionView);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("mobile pane geometry", () => {
  it.each(["editor", "overview"] as const)("keeps %s editing active when the visible pane becomes short", async mode => {
    const f = await ingestionHarness(mode);
    const shell = (f.view as unknown as { shell: ViewShell }).shell;
    Object.defineProperty(f.root, "clientWidth", { value: 412 });
    vi.spyOn(f.root, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(0, 60, 412, 700));
    const viewport = { width: 412, height: 190, offsetTop: 0, offsetLeft: 0 };
    Object.defineProperty(f.win, "visualViewport", { configurable: true, value: viewport });
    try {
      shell.handleMobileResize();
      expect(f.root.classList.contains("is-short-touch-editing")).toBe(false);
      f.view.editor.beginEditingBlock("first", mode === "overview" ? "overview" : "card");
      await f.render();
      shell.syncTouchDock();
      shell.handleMobileResize();
      expect(f.root.classList.contains("is-short-touch-editing")).toBe(true);
      const textarea = f.card().querySelector("textarea")!;
      textarea.focus();
      textarea.value = "Draft across viewport changes";
      textarea.dispatchEvent(new f.win.Event("input", { bubbles: true }));
      viewport.height = 600;
      shell.handleMobileResize();
      expect(f.root.classList.contains("is-short-touch-editing")).toBe(false);
      expect(f.win.document.activeElement).toBe(textarea);
      expect(f.view.editor.getSession()?.value).toBe("Draft across viewport changes");

      viewport.height = 190;
      shell.handleMobileResize();
      expect(f.root.classList.contains("is-short-touch-editing")).toBe(true);
      f.root.querySelector<HTMLButtonElement>('.arbor-touch-dock button[aria-label="Cancel"]')!.click();
      shell.handleMobileResize();
      expect(f.root.classList.contains("is-short-touch-editing")).toBe(false);
      expect(f.view.editor.getSession()).toBeNull();
      expect(f.writes).toEqual([]);
    } finally { f.view.teardownShell(); }
  });

  it("keeps the dock above Obsidian's centered floating navbar", async () => {
    const f = await ingestionHarness();
    Object.defineProperty(f.root, "clientWidth", { value: 412 });
    vi.spyOn(f.root, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(0, 100, 412, 800));
    Object.defineProperty(f.win, "visualViewport", { configurable: true, value: {
      width: 412, height: 900, offsetTop: 0, offsetLeft: 0
    } });
    const bar = f.win.document.body.createDiv({ cls: "mobile-navbar" });
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(48, 840, 316, 52));
    const shell = (f.view as unknown as { shell: ViewShell }).shell;
    try {
      shell.handleMobileResize();
      expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("740px");
      bar.setCssStyles({ opacity: "0" });
      shell.handleMobileResize();
      expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("800px");
    } finally { f.view.teardownShell(); }
  });

  it("never forces a 120px frame into a keyboard-compressed 20px pane", async () => {
    const f = await ingestionHarness();
    Object.defineProperty(f.root, "clientWidth", { value: 375 });
    vi.spyOn(f.root, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(0, 80, 375, 820));
    Object.defineProperty(f.win, "visualViewport", { configurable: true, value: { height: 100, offsetTop: 0 } });
    const shell = (f.view as unknown as { shell: ViewShell }).shell;
    shell.handleMobileResize();
    await new Promise(resolve => f.win.requestAnimationFrame(resolve));
    const height = Number.parseFloat(f.root.style.getPropertyValue("--arbor-mobile-height"));
    expect(height).toBeLessThanOrEqual(20);
    f.view.teardownShell();
  });

  it("restores height on viewport scroll and ignores hidden or other-pane toolbar bounds", async () => {
    const f = await ingestionHarness();
    Object.defineProperty(f.root, "clientWidth", { value: 375 });
    vi.spyOn(f.root, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(500, 80, 375, 820));
    const viewport = Object.assign(new f.win.EventTarget(), { height: 500, width: 1000, offsetTop: 0, offsetLeft: 0 });
    Object.defineProperty(f.win, "visualViewport", { configurable: true, value: viewport });
    const bar = f.win.document.body.createDiv({ cls: "mobile-toolbar" });
    bar.setCssStyles({ opacity: "0" });
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(0, 400, 1000, 50));
    const shell = (f.view as unknown as { shell: ViewShell }).shell;
    const resize = new MobileViewportController(f.root, () => shell.handleMobileResize());
    const frame = () => new Promise(resolve => f.win.requestAnimationFrame(resolve));
    await frame();
    expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("420px");
    viewport.height = 900;
    viewport.dispatchEvent(new f.win.Event("scroll"));
    await frame();
    expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("820px");
    bar.setCssStyles({ opacity: "1" });
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new f.win.DOMRect(0, 400, 400, 50));
    viewport.dispatchEvent(new f.win.Event("resize"));
    await frame();
    expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("820px");
    resize.dispose();
    viewport.height = 300;
    viewport.dispatchEvent(new f.win.Event("scroll"));
    await frame();
    expect(f.root.style.getPropertyValue("--arbor-mobile-height")).toBe("820px");
    f.view.teardownShell();
  });
});
