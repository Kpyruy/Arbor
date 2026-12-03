import { ButtonComponent, Menu, Modal, type App } from "obsidian";
import type { BranchTemplate } from "../../model/branchTemplates";
import type { BranchTemplateLibrary } from "../../templates/BranchTemplateLibrary";
import { appendBranchTemplatePreview } from "../templates/branchTemplatePreview";
import { ArborConfirmModal } from "./ArborConfirmModal";

export type TemplateTargetId = "child" | "sibling" | "root";
export interface TemplateTarget { id: TemplateTargetId; label: string }

interface TemplateManagerOptions {
  library: BranchTemplateLibrary;
  targets: readonly TemplateTarget[];
  warnings(template: BranchTemplate): readonly string[];
  insert(templateId: string, target: TemplateTargetId): Promise<void>;
}

function useTemplateViewport(container: HTMLElement, modal: HTMLElement): () => void {
  container.addClass("arbor-template-container");
  modal.addClass("arbor-template-modal");
  const viewport = modal.ownerDocument.defaultView?.visualViewport;
  const update = () => {
    if (!viewport) return;
    container.style.setProperty("--arbor-template-viewport", `${viewport.height}px`);
    container.style.setProperty("--arbor-template-viewport-top", `${viewport.offsetTop}px`);
  };
  update();
  viewport?.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  return () => {
    viewport?.removeEventListener("resize", update);
    viewport?.removeEventListener("scroll", update);
  };
}

export class BranchTemplatesModal extends Modal {
  private builtin = false;
  private selected: BranchTemplate | null = null;
  private pending = false;
  private active = false;
  private actionsMenu: Menu | null = null;
  private stopViewport?: () => void;
  private readonly stopPreviews: Array<() => void> = [];
  private status!: HTMLElement;

  constructor(app: App, private readonly options: TemplateManagerOptions) { super(app); }

  onOpen(): void {
    this.active = true;
    this.stopViewport = useTemplateViewport(this.containerEl, this.modalEl);
    this.modalEl.addClass("arbor-template-manager");
    this.render();
  }

  onClose(): void {
    this.active = false;
    this.actionsMenu?.hide();
    this.stopViewport?.();
    this.clearPreviews();
    this.contentEl.empty();
  }

  private clearPreviews(): void {
    for (const stop of this.stopPreviews.splice(0)) stop();
  }

  private render(focus?: string): void {
    if (!this.active) return;
    const { contentEl: root } = this;
    const { library, targets } = this.options;
    this.actionsMenu?.hide();
    this.clearPreviews();
    root.empty();
    root.createEl("h2", { cls: "arbor-template-title", text: this.selected ? "Insert template" : "Branch templates" });
    this.status = root.createEl("p", { cls: "arbor-template-status", attr: { role: "status", "aria-live": "polite" } });
    if (this.selected) {
      const current = this.selected;
      root.createEl("h4", { text: current.name });
      this.stopPreviews.push(appendBranchTemplatePreview(root, current));
      const locations = root.createEl("fieldset", { cls: "arbor-template-locations" });
      locations.createEl("legend", { text: "Insert location" });
      const choices = targets.map((entry, index) => {
        const label = locations.createEl("label", { cls: "arbor-template-toggle" });
        const input = label.createEl("input", { attr: { type: "radio", name: "arbor-template-location", value: entry.id } });
        input.checked = index === 0;
        label.createSpan({ text: entry.label });
        return { input, id: entry.id };
      });
      for (const warning of this.options.warnings(current)) root.createEl("p", { text: warning, cls: "arbor-template-warning" });
      const actions = root.createDiv({ cls: "arbor-template-actions" });
      new ButtonComponent(actions).setButtonText("Back").onClick(() => {
        if (!this.pending) { this.selected = null; this.render(); }
      });
      new ButtonComponent(actions).setButtonText("Insert branch").setCta().onClick(() => {
        const id = choices.find(entry => entry.input.checked)?.id;
        if (id) void this.run(async () => { await this.options.insert(current.id, id); if (this.active) this.close(); });
      });
      choices[0]?.input.focus();
      return;
    }

    const tabs = root.createDiv({ cls: "arbor-template-tabs", attr: { "aria-label": "Template collections", role: "group" } });
    for (const [builtin, label] of [[false, "My templates"], [true, "Built-in"]] as const) {
      const tab = new ButtonComponent(tabs).setButtonText(label).onClick(() => {
        if (!this.pending) { this.builtin = builtin; this.render(label); }
      }).buttonEl;
      tab.setAttribute("aria-pressed", String(builtin === this.builtin));
      if (label === focus) tab.focus();
    }
    if (library.readOnly) root.createEl("p", { text: "This template library version is read-only." });
    const list = root.createDiv({ cls: "arbor-template-list" });
    const templates = library.list().filter(template => Boolean(template.builtin) === this.builtin);
    if (!templates.length) list.createEl("p", { cls: "arbor-template-empty", text: "Save a branch as a template from its card menu, or duplicate a built-in." });
    for (const template of templates) {
      const tile = list.createEl("section", { cls: "arbor-template-tile" });
      tile.createEl("h3", { text: template.name });
      const actions = tile.createDiv({ cls: "arbor-template-row-actions" });
      new ButtonComponent(actions).setButtonText("Insert…").setClass("arbor-template-insert").setDisabled(!targets.length).onClick(() => {
        if (!this.pending) { this.selected = template; this.render(); }
      });
      if (!library.readOnly) {
        const label = `Actions for ${template.name}`;
        const more = new ButtonComponent(actions).setIcon("ellipsis").setClass("clickable-icon").setTooltip(label);
        const button = more.buttonEl;
        button.setAttribute("aria-label", label);
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-expanded", "false");
        more.onClick(() => this.openActions(button, template));
      }
      this.stopPreviews.push(appendBranchTemplatePreview(tile, template));
    }
  }

  private openActions(anchor: HTMLButtonElement, template: BranchTemplate): void {
    const { library } = this.options;
    if (this.pending || !this.active || library.readOnly) return;
    this.actionsMenu?.hide();
    const menu = new Menu();
    menu.addItem(item => item.setTitle("Duplicate").setIcon("copy").onClick(() => {
      void this.run(async () => { await library.duplicate(template.id); this.builtin = false; this.render("My templates"); });
    }));
    if (!template.builtin) {
      menu.addItem(item => item.setTitle("Rename").setIcon("pencil").onClick(() => {
        if (this.pending || !this.active) return;
        new TemplateNameModal(this.app, "Rename template", template.name, async name => {
          await library.rename(template.id, name);
          this.render("My templates");
        }).open();
      }));
      menu.addSeparator();
      menu.addItem(item => item.setTitle("Delete…").setIcon("trash-2").setWarning(true).onClick(() => {
        void this.run(async () => {
          if (!await new ArborConfirmModal(this.app, "Delete template?", `Remove “${template.name}” from the library? Notes already using it are unchanged.`, "Delete template").waitForChoice()) return;
          await library.remove(template.id);
          this.render("My templates");
        });
      }));
    }
    this.actionsMenu = menu;
    anchor.setAttribute("aria-expanded", "true");
    menu.onHide(() => {
      if (this.actionsMenu === menu) this.actionsMenu = null;
      anchor.setAttribute("aria-expanded", "false");
      if (this.active && anchor.isConnected) anchor.focus({ preventScroll: true });
    });
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 6, left: true }, anchor.ownerDocument);
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.pending || !this.active) return;
    this.pending = true;
    this.status.textContent = "";
    try { await action(); }
    catch (error) { if (this.active) this.status.textContent = error instanceof Error ? error.message : String(error); }
    finally { this.pending = false; }
  }
}

export class TemplateNameModal extends Modal {
  private name: string;
  private includeText: boolean;
  private busy = false;
  private discard = false;
  private confirming = false;
  private active = false;
  private stopViewport?: () => void;
  private stopPreview?: () => void;

  constructor(app: App, private readonly heading: string, private readonly initialName: string,
    private readonly save: (name: string, includeText: boolean) => Promise<void>,
    private readonly capturePreview?: (includeText: boolean) => BranchTemplate) {
    super(app);
    this.name = initialName;
    this.includeText = Boolean(capturePreview);
  }

  onOpen(): void {
    this.active = true;
    this.stopViewport = useTemplateViewport(this.containerEl, this.modalEl);
    const { contentEl: root } = this;
    root.empty();
    root.createEl("h3", { text: this.heading });
    const label = root.createEl("label", { cls: "arbor-template-field", text: "Template name" });
    const input = label.createEl("input", { attr: { type: "text", "aria-label": "Template name", value: this.name } });
    input.addEventListener("input", () => { this.name = input.value; });
    if (this.capturePreview) {
      const capturePreview = this.capturePreview;
      const choice = root.createEl("label", { cls: "arbor-template-toggle" });
      const checkbox = choice.createEl("input", { attr: { type: "checkbox" } });
      checkbox.checked = this.includeText;
      choice.createSpan({ text: "Include card text and links" });
      const preview = root.createDiv();
      const update = () => {
        this.includeText = checkbox.checked;
        this.stopPreview?.();
        preview.empty();
        this.stopPreview = appendBranchTemplatePreview(preview, capturePreview(this.includeText));
      };
      checkbox.addEventListener("change", update);
      update();
    }
    const status = root.createEl("p", { cls: "arbor-template-status", attr: { role: "status", "aria-live": "polite" } });
    const actions = root.createDiv({ cls: "arbor-template-actions" });
    new ButtonComponent(actions).setButtonText("Cancel").onClick(() => this.close());
    const save = new ButtonComponent(actions).setButtonText("Save template").setCta().onClick(async () => {
      if (!this.active || this.busy || this.confirming) return;
      const name = this.name.trim();
      if (!name) { status.textContent = "Enter a template name."; input.focus(); return; }
      this.busy = true;
      save.setDisabled(true);
      const fields = root.querySelectorAll("input");
      fields.forEach(field => { field.disabled = true; });
      status.textContent = "";
      try {
        await this.save(name, this.includeText);
        if (this.active) super.close();
      } catch (error) {
        if (this.active) status.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
        save.setDisabled(false);
        fields.forEach(field => { field.disabled = false; });
      }
    });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save.buttonEl.click(); }
    });
    input.focus();
  }

  override close(): void {
    if (this.busy || this.confirming) return;
    if (this.discard || (this.name === this.initialName && this.includeText === Boolean(this.capturePreview))) { super.close(); return; }
    this.confirming = true;
    void new ArborConfirmModal(this.app, "Discard changes?", "The template draft has not been saved.", "Discard changes").waitForChoice()
      .then(discard => { this.confirming = false; if (discard && this.active) { this.discard = true; this.close(); } });
  }

  onClose(): void {
    this.active = false;
    this.stopViewport?.();
    this.stopPreview?.();
    this.contentEl.empty();
  }
}
