import { build } from "esbuild";
import { createRequire } from "node:module";
import type { App } from "obsidian";
import { beforeAll, expect, it, vi } from "vitest";
import { BranchTemplateLibrary } from "../src/templates/BranchTemplateLibrary";
import { captureTemplate } from "../src/model/branchTemplates";
import { fixtureTree } from "./helpers/arborFixtures";

const { Window: DomWindow } = createRequire(import.meta.url)("happy-dom") as { Window: new () => Window & typeof globalThis };
let modals: typeof import("../src/view/modals/BranchTemplatesModal");

beforeAll(async () => {
  const result = await build({
    entryPoints: ["src/view/modals/BranchTemplatesModal.ts"], bundle: true, write: false, format: "esm", platform: "node",
    plugins: [{ name: "template-modal-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "host" }));
      builder.onLoad({ filter: /.*/, namespace: "host" }, () => ({ loader: "js", contents: `
        export class Modal {
          constructor(app) { this.app = app; this.containerEl = app.root.createDiv(); this.modalEl = this.containerEl.createDiv(); this.contentEl = this.modalEl.createDiv(); }
          open() { this.onOpen(); }
          close() { this.onClose(); this.containerEl.remove(); }
        }
        export class ButtonComponent {
          constructor(root) { this.buttonEl = root.createEl('button'); }
          setButtonText(text) { this.buttonEl.textContent = text; return this; }
          setDisabled(value) { this.buttonEl.disabled = value; return this; }
          setIcon() { return this; } setTooltip() { return this; }
          setClass(name) { this.buttonEl.classList.add(name); return this; }
          setCta() { return this; } setWarning() { return this; }
          onClick(action) { this.buttonEl.addEventListener('click', action); return this; }
        }
        export class Menu {
          items = [];
          addItem(configure) {
            const item = {
              setTitle(title) { this.title = title; return this; },
              setIcon() { return this; }, setWarning() { return this; },
              onClick(action) { this.action = action; return this; }
            };
            configure(item);
            this.items.push(item);
            return this;
          }
          addSeparator() { return this; }
          onHide(action) { this.hidden = action; }
          hide() { this.el?.remove(); this.hidden?.(); }
          showAtPosition(_position, doc) {
            this.el = doc.body.createDiv({ cls: 'menu' });
            for (const item of this.items) this.el.createEl('button', { text: item.title }).addEventListener('click', () => {
              this.hide(); item.action();
            });
          }
        }
      ` }));
    } }]
  });
  modals = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`) as typeof modals;
});

async function harness() {
  const win = new DomWindow();
  function createSvg(this: HTMLElement | SVGElement, tag: string, options: { cls?: string; attr?: Record<string, string> } = {}) {
    const el = this.ownerDocument.createElementNS("http://www.w3.org/2000/svg", tag);
    if (options.cls) el.setAttribute("class", options.cls);
    for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
    this.append(el);
    return el;
  }
  Object.assign(win.HTMLElement.prototype, {
    createEl(this: HTMLElement, tag: string, options: { text?: string; cls?: string; attr?: Record<string, string> } = {}) {
      const el = this.ownerDocument.createElement(tag);
      if (options.text) el.textContent = options.text;
      if (options.cls) el.className = options.cls;
      for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
      if (options.cls === "arbor-template-preview-viewport") {
        Object.defineProperties(el, { clientWidth: { value: 440 }, clientHeight: { value: 112 } });
      }
      this.append(el);
      return el;
    },
    createSvg,
    setCssProps(this: HTMLElement, props: Record<string, string>) {
      for (const [key, value] of Object.entries(props)) this.style.setProperty(key, value);
    },
    createDiv(this: HTMLElement, options: object) { return this.createEl("div", options); },
    createSpan(this: HTMLElement, options: object) { return this.createEl("span", options); },
    addClass(this: HTMLElement, cls: string) { this.classList.add(cls); },
    empty(this: HTMLElement) { this.replaceChildren(); }
  });
  Object.assign(win.SVGElement.prototype, { createSvg });
  const root = win.document.body;
  const app = { root } as unknown as App;
  let failed = false;
  const library = new BranchTemplateLibrary(undefined, async () => {
    await Promise.resolve();
    if (failed) throw Error("Disk unavailable");
  });
  await library.save(captureTemplate(fixtureTree(), "first", "Source.md", { includeText: true, name: "Test outline", id: "test" }));
  const insert = vi.fn<(id: string, target: string) => Promise<void>>().mockResolvedValue(undefined);
  const modal = new modals.BranchTemplatesModal(app, {
    library, targets: [{ id: "child", label: "Child of Target" }],
    warnings: () => ["Missing attachment: Missing.png"], insert
  });
  modal.open();
  return {
    root, win, library, insert, modal, fail: () => { failed = true; },
    actions(name = "Test outline") {
      const button = root.querySelector<HTMLButtonElement>(`button[aria-label="Actions for ${name}"]`);
      expect(button?.getAttribute("aria-haspopup")).toBe("menu");
      button!.click();
    },
    click(text: string) {
      const el = Array.from(root.querySelectorAll("button")).find(btn => btn.textContent === text);
      if (!el) throw Error("Missing " + text);
      el.click();
    },
    name(value: string) {
      const input = root.querySelector<HTMLInputElement>('input[aria-label="Template name"]')!;
      input.value = value;
      input.dispatchEvent(new win.Event("input"));
    }
  };
}

it("keeps a rename draft out of the library and note until the user saves", async () => {
  const qa = await harness();
  qa.actions();
  qa.click("Rename");
  qa.name("Uncommitted");
  qa.click("Cancel");
  expect(qa.root.textContent).toContain("Discard changes?");
  qa.click("Discard changes");
  await vi.waitFor(() => expect(qa.root.querySelector('input[aria-label="Template name"]')).toBeNull());
  expect(qa.library.list().find(t => t.id === "test")?.name).toBe("Test outline");
  expect(qa.insert).not.toHaveBeenCalled();
});

it("keeps the typed draft visible when saving fails", async () => {
  const qa = await harness();
  qa.actions();
  qa.click("Rename");
  qa.name("Keep this");
  qa.fail();
  qa.click("Save template");
  await vi.waitFor(() => expect(qa.root.textContent).toContain("Disk unavailable"));
  expect(qa.root.querySelector<HTMLInputElement>('input[aria-label="Template name"]')?.value).toBe("Keep this");
  expect(qa.library.list().find(t => t.id === "test")?.name).toBe("Test outline");
});

it("previews the exact insertion target and missing files before changing the note", async () => {
  const qa = await harness();
  qa.click("Insert…");
  expect(qa.root.textContent).toContain("Child of Target");
  expect(qa.root.textContent).toContain("Missing attachment: Missing.png");
  expect(qa.insert).not.toHaveBeenCalled();
  qa.click("Insert branch");
  expect(qa.insert).toHaveBeenCalledOnce();
  expect(qa.insert).toHaveBeenCalledWith("test", "child");
});

it("keeps preview zoom bounded, independent and read-only", async () => {
  const qa = await harness();
  qa.click("Built-in");
  const viewport = qa.root.querySelector<HTMLElement>('[aria-label="Branch preview for Thesis outline"]');
  expect(viewport).not.toBeNull();
  expect(viewport?.textContent).toContain("Thesis");
  expect(viewport?.textContent).toContain("Conclusion");
  const out = qa.root.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!;
  const zoomIn = qa.root.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!;
  for (let i = 0; i < 10; ++i) zoomIn.click();
  expect(zoomIn.disabled).toBe(true);
  expect(qa.root.textContent).toContain("200%");
  for (let i = 0; i < 10; ++i) out.click();
  expect(out.disabled).toBe(true);
  expect(qa.root.textContent).toContain("50%");
  qa.click("Insert…");
  expect(qa.root.textContent).toContain("100%");
  expect(qa.insert).not.toHaveBeenCalled();
});

it("renders more cards as the preview scrolls instead of truncating the branch", async () => {
  const qa = await harness();
  const blocks = Array.from({ length: 64 }, (_, i) => ({
    id: `step-${i}`, parentId: i ? `step-${i - 1}` : null, order: 0, content: `Step ${i}`, after: ""
  }));
  await qa.library.save({ id: "deep", name: "Deep branch", version: 1, blocks });
  qa.click("Built-in");
  qa.click("My templates");
  const viewport = qa.root.querySelector<HTMLElement>('[aria-label="Branch preview for Deep branch"]')!;
  expect(viewport).toBeTruthy();
  expect(viewport.textContent).toContain("Step 0");
  expect(viewport.textContent).not.toContain("Step 63");
  const extent = viewport.firstElementChild as HTMLElement;
  viewport.scrollLeft = parseFloat(extent.style.getPropertyValue("--arbor-template-width")) - viewport.clientWidth;
  viewport.dispatchEvent(new qa.win.Event("scroll"));
  await vi.waitFor(() => expect(viewport.textContent).toContain("Step 63"));
  expect(viewport.textContent).not.toContain("Step 0");
});

it("can cancel deletion, and duplicates built-ins without editing them", async () => {
  const qa = await harness();
  expect(qa.root.querySelector("details")).toBeNull();
  expect(qa.root.textContent).not.toContain("Duplicate");
  qa.actions();
  qa.click("Delete…");
  qa.click("Cancel");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(qa.library.list().some(t => t.id === "test")).toBe(true);
  qa.click("Built-in");
  qa.actions("Thesis outline");
  expect(qa.root.querySelector(".menu")?.textContent).toBe("Duplicate");
  qa.click("Duplicate");
  await vi.waitFor(() => expect(qa.library.list().some(t => !t.builtin && t.name === "Thesis outline copy")).toBe(true));
});
