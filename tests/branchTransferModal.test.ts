import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { BranchTransferChoice, BranchTransferPreview } from "../src/view/modals/BranchTransferModal";

const stylesSource = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");

const { Window: DomWindow } = createRequire(import.meta.url)("happy-dom") as { Window: new () => Window & typeof globalThis };
let Modal: typeof import("../src/view/modals/BranchTransferModal").BranchTransferModal;

beforeAll(async () => {
  const result = await build({
    entryPoints: ["src/view/modals/BranchTransferModal.ts"], bundle: true, write: false, format: "esm", platform: "node",
    plugins: [{ name: "modal-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "host" }));
      builder.onLoad({ filter: /.*/, namespace: "host" }, () => ({ loader: "js", contents: `
        export class Modal {
          constructor(app) { this.app = app; this.modalEl = app.root.createDiv(); this.contentEl = this.modalEl.createDiv(); }
          open() { this.onOpen(); }
          close() { this.onClose?.(); this.modalEl.remove(); }
        }
        export class ButtonComponent {
          constructor(root) { this.buttonEl = root.createEl('button'); }
          setButtonText(text) { this.buttonEl.textContent = text; return this; }
          setDisabled(value) { this.buttonEl.disabled = value; return this; }
          setCta() { return this; } setWarning() { return this; }
          onClick(action) { this.buttonEl.addEventListener('click', action); return this; }
        }
        export class FuzzySuggestModal extends Modal {
          setPlaceholder() {}
          onOpen() { for (const item of this.getItems()) {
            this.contentEl.createEl('button', { text: this.getItemText(item) }).addEventListener('click', event => {
              this.close(); this.onChooseItem(item, event);
            });
          } }
        }
        export function setIcon() {}
      ` }));
    } }]
  });
  ({ BranchTransferModal: Modal } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`) as typeof import("../src/view/modals/BranchTransferModal"));
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const preview: BranchTransferPreview = {
  destinationPath: "Notes/Branch.md", links: [], warnings: [], anchorCount: 0
};

function harness(overrides: {
  preview?: (choice: BranchTransferChoice) => Promise<BranchTransferPreview>;
  execute?: (choice: BranchTransferChoice, result: BranchTransferPreview, consent: boolean) => Promise<void>;
} = {}) {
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
  const execute = vi.fn(overrides.execute ?? (async () => undefined));
  const prepare = vi.fn(overrides.preview ?? (async () => preview));
  const root = win.document.body;
  const options = {
    defaultName: "Branch", defaultFolder: "Notes", blockCount: 3, preview: prepare, execute,
    folders: () => ["Notes", "Projects/Arbor"]
  };
  const modal = new Modal({ root } as unknown as App, options);
  modal.open();
  return {
    root, modal, execute, prepare,
    click(text: string) {
      const button = Array.from(root.querySelectorAll("button")).find(el => el.textContent === text);
      if (!button) throw Error(`Missing button: ${text}`);
      button.click();
      return button;
    },
    select(value: string) {
      const input = root.querySelector<HTMLInputElement>(`input[type=radio][value="${value}"]`)!;
      input.checked = true;
      input.dispatchEvent(new win.Event("change", { bubbles: true }));
    },
    name(value: string) {
      const input = root.querySelector<HTMLInputElement>('input[aria-label="Note name"]')!;
      input.value = value;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    }
  };
}

async function settle() { await Promise.resolve(); await Promise.resolve(); }

describe("BranchTransferModal", () => {
  it("defaults to Copy + Arbor, keeps Markdown layout hidden, and requires review before execution", async () => {
    const qa = harness();
    expect(qa.root.querySelector<HTMLInputElement>('input[value="copy"]')!.checked).toBe(true);
    expect(qa.root.querySelector<HTMLInputElement>('input[value="arbor"]')!.checked).toBe(true);
    expect(qa.root.querySelector<HTMLElement>('[aria-label="Markdown layout"]')!.hidden).toBe(true);
    expect(qa.execute).not.toHaveBeenCalled();
    qa.click("Review transfer");
    await settle();
    expect(qa.prepare).toHaveBeenCalledWith({ name: "Branch", folderPath: "Notes", operation: "copy", format: "arbor", layout: "flat" });
    expect(qa.execute).not.toHaveBeenCalled();
    qa.click("Copy branch");
    await settle();
    expect(qa.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: "copy" }), preview, false);
  });

  it("shows Markdown layouts only for Markdown and passes the selected layout", async () => {
    const qa = harness();
    qa.select("markdown");
    expect(qa.root.querySelector<HTMLElement>('[aria-label="Markdown layout"]')!.hidden).toBe(false);
    qa.select("nested");
    qa.click("Review transfer");
    await settle();
    expect(qa.prepare).toHaveBeenCalledWith(expect.objectContaining({ format: "markdown", layout: "nested" }));
    qa.select("arbor");
    expect(qa.root.querySelector<HTMLElement>('[aria-label="Markdown layout"]')!.hidden).toBe(true);
  });

  it("chooses an existing folder or the vault root and invalidates the old review", async () => {
    const qa = harness();
    qa.click("Review transfer");
    await settle();
    const old = Array.from(qa.root.querySelectorAll("button")).find(button => button.textContent === "Copy branch")!;
    qa.root.querySelector<HTMLButtonElement>('[aria-label="Choose folder: Notes"]')!.click();
    qa.click("Projects/Arbor");
    old.click();
    expect(qa.execute).not.toHaveBeenCalled();
    qa.click("Review transfer");
    await settle();
    expect(qa.prepare).toHaveBeenLastCalledWith(expect.objectContaining({ folderPath: "Projects/Arbor" }));
    qa.root.querySelector<HTMLButtonElement>('[aria-label="Choose folder: Projects/Arbor"]')!.click();
    qa.click("Vault root");
    qa.click("Review transfer");
    await settle();
    expect(qa.prepare).toHaveBeenLastCalledWith(expect.objectContaining({ folderPath: "" }));
  });

  it("keeps hidden option groups out of layout and wraps long reference previews", () => {
    const qa = harness();
    expect(qa.root.querySelector(".arbor-branch-transfer-modal .arbor-branch-transfer-review")).not.toBeNull();
    const css = stylesSource.replace(/\s+/g, " ");
    // The group's display: grid would otherwise override the [hidden] attribute in Obsidian.
    expect(css).toContain(".arbor-clean-export-group[hidden] { display: none; }");
    expect(css).toMatch(/\.arbor-branch-transfer-review pre \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/);
  });

  it("never executes after cancellation, including an outstanding preview", async () => {
    const pending = deferred<BranchTransferPreview>();
    const qa = harness({ preview: () => pending.promise });
    qa.click("Review transfer");
    qa.click("Cancel");
    pending.resolve(preview);
    await settle();
    expect(qa.root.textContent).toBe("");
    expect(qa.execute).not.toHaveBeenCalled();
  });

  it("invalidates an old confirm button and ignores previews resolved after a field change", async () => {
    const old = deferred<BranchTransferPreview>();
    const qa = harness();
    qa.click("Review transfer");
    await settle();
    const oldButton = Array.from(qa.root.querySelectorAll("button")).find(button => button.textContent === "Copy branch")!;
    expect(oldButton.textContent).toBe("Copy branch");
    qa.name("Changed");
    oldButton.click();
    expect(qa.execute).not.toHaveBeenCalled();
    qa.prepare.mockImplementationOnce(() => old.promise);
    qa.click("Review transfer");
    qa.select("move");
    old.resolve(preview);
    await settle();
    expect(qa.root.textContent).not.toContain("Destination:");
    expect(qa.execute).not.toHaveBeenCalled();
  });

  it("keeps the newest preview when an older request settles later", async () => {
    const first = deferred<BranchTransferPreview>();
    const qa = harness();
    qa.prepare.mockImplementationOnce(() => first.promise);
    qa.click("Review transfer");
    qa.name("Newest");
    qa.prepare.mockResolvedValueOnce({ ...preview, destinationPath: "Notes/Newest.md" });
    qa.click("Review transfer");
    await settle();
    first.resolve(preview);
    await settle();
    expect(qa.root.textContent).toContain("Destination: Notes/Newest.md");
    expect(qa.root.textContent).not.toContain("Destination: Notes/Branch.md");
    qa.click("Cancel");
    expect(qa.execute).not.toHaveBeenCalled();
  });

  it.each([false, true])("updates inbound references only with separate consent: %s", async (consent) => {
    const result = { ...preview, destinationPath: "Notes/Branch 1.md", anchorCount: 2,
      warnings: ["Review unresolved relative links."], links: [{ path: "Reference.md", before: "old fragment", after: "new fragment" }] };
    const qa = harness({ preview: async () => result });
    qa.select("move");
    qa.click("Review transfer");
    await settle();
    expect(qa.root.textContent).toContain("old fragment");
    expect(qa.root.textContent).toContain("new fragment");
    expect(qa.root.textContent).toContain("suffix");
    expect(qa.root.textContent).toContain("2 ordinary Markdown block anchors");
    expect(qa.root.textContent).toContain("Review unresolved relative links.");
    const checkbox = qa.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);
    checkbox.checked = consent;
    qa.click("Move branch");
    await settle();
    expect(qa.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: "move" }), result, consent);
  });

  it("submits once even when the button is clicked repeatedly while IO is pending", async () => {
    const pending = deferred<void>();
    const qa = harness({ execute: () => pending.promise });
    qa.click("Review transfer");
    await settle();
    const button = qa.click("Copy branch");
    button.dispatchEvent(new button.ownerDocument.defaultView!.Event("click"));
    expect(qa.execute).toHaveBeenCalledTimes(1);
    pending.resolve();
    await settle();
    expect(qa.root.textContent).toBe("");
  });

  it("shows preview and execution errors without retrying a possibly partial transfer", async () => {
    const qa = harness({ execute: async () => { throw Error("Source changed; recovery copy retained."); } });
    qa.prepare.mockRejectedValueOnce(Error("Preview failed"));
    qa.click("Review transfer");
    await settle();
    expect(qa.root.textContent).toContain("Preview failed");
    qa.click("Review transfer");
    await settle();
    qa.click("Copy branch");
    await settle();
    expect(qa.root.textContent).toContain("Source changed; recovery copy retained.");
    expect(qa.execute).toHaveBeenCalledTimes(1);
    expect(qa.root.querySelector<HTMLInputElement>('input[aria-label="Note name"]')!.disabled).toBe(true);
  });
});
