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
          setCta() { return this; } setWarning() { return this; }
          onClick(action) { this.buttonEl.addEventListener('click', action); return this; }
        }
      ` }));
    } }]
  });
  modals = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`) as typeof modals;
});

async function harness() {
  const win = new DomWindow();
  Object.assign(win.HTMLElement.prototype, {
    createEl(this: HTMLElement, tag: string, options: { text?: string; cls?: string; attr?: Record<string, string> } = {}) {
      const el = this.ownerDocument.createElement(tag);
      if (options.text) el.textContent = options.text;
      if (options.cls) el.className = options.cls;
      for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
      this.append(el);
      return el;
    },
    createDiv(this: HTMLElement, options: object) { return this.createEl("div", options); },
    createSpan(this: HTMLElement, options: object) { return this.createEl("span", options); },
    addClass(this: HTMLElement, cls: string) { this.classList.add(cls); },
    empty(this: HTMLElement) { this.replaceChildren(); }
  });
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
    root, library, insert, modal, fail: () => { failed = true; },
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

it("can cancel deletion, and duplicates built-ins without editing them", async () => {
  const qa = await harness();
  qa.click("Delete…");
  qa.click("Cancel");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(qa.library.list().some(t => t.id === "test")).toBe(true);
  qa.click("Built-in");
  expect(qa.root.querySelector<HTMLButtonElement>('button[aria-label="Delete Thesis outline"]')?.disabled).toBe(true);
  qa.click("Duplicate");
  await vi.waitFor(() => expect(qa.library.list().some(t => !t.builtin && t.name === "Thesis outline copy")).toBe(true));
});
