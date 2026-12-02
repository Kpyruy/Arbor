import { ButtonComponent, Modal, type App } from "obsidian";
import type { BranchTemplate } from "../../model/branchTemplates";
import { buildLinearOrder } from "../../model/tree";
import type { BranchTemplateLibrary } from "../../templates/BranchTemplateLibrary";
import { extractSnippet } from "../../utils";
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

function appendOutline(parent: HTMLElement, template: BranchTemplate): void {
  const list = parent.createEl("ul", { cls: "arbor-template-outline", attr: { "aria-label": "Branch preview" } });
  const depths = new Map<string, number>();
  const ordered = buildLinearOrder({ version: 1, prefix: "", blocks: template.blocks });
  for (const block of ordered.slice(0, 4)) {
    const depth = block.parentId === null ? 0 : (depths.get(block.parentId) ?? 0) + 1;
    depths.set(block.id, depth);
    const item = list.createEl("li", { text: extractSnippet(block.content, 60) || "Empty card" });
    item.style.setProperty("--arbor-template-indent", `${Math.min(depth, 4) * 0.75}em`);
  }
  if (ordered.length > 4) list.createEl("li", { text: `+${ordered.length - 4} more cards` });
}

export class BranchTemplatesModal extends Modal {
  private builtin = false;
  private selected: BranchTemplate | null = null;
  private pending = false;
  private active = false;
  private stopViewport?: () => void;
  private status!: HTMLElement;

  constructor(app: App, private readonly options: TemplateManagerOptions) { super(app); }

  onOpen(): void {
    this.active = true;
    this.stopViewport = useTemplateViewport(this.containerEl, this.modalEl);
    this.render();
  }

  onClose(): void { this.active = false; this.stopViewport?.(); this.contentEl.empty(); }

  private render(focus?: string): void {
    if (!this.active) return;
    const { contentEl: root } = this;
    const { library, targets } = this.options;
    root.empty();
    root.createEl("h3", { text: this.selected ? "Insert template" : "Branch templates" });
    this.status = root.createEl("p", { cls: "arbor-template-status", attr: { role: "status", "aria-live": "polite" } });
    if (this.selected) {
      const current = this.selected;
      root.createEl("h4", { text: current.name });
      appendOutline(root, current);
      const locations = root.createEl("fieldset", { cls: "arbor-template-locations" });
      locations.createEl("legend", { text: "Insert location" });
      const choices = targets.map((entry, index) => {
        const label = locations.createEl("label", { cls: "arbor-template-toggle" });
        const input = label.createEl("input", { attr: { type: "radio", name: "arbor-template-location", value: entry.id } });
        input.checked = index === 0;
        label.createEl("span", { text: entry.label });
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

    const tabs = root.createDiv({ cls: "arbor-template-actions", attr: { "aria-label": "Template collections", role: "group" } });
    for (const [builtin, label] of [[false, "My templates"], [true, "Built-in"]] as const) {
      const tab = new ButtonComponent(tabs).setButtonText(label).onClick(() => {
        if (!this.pending) { this.builtin = builtin; this.render(label); }
      }).buttonEl;
      tab.setAttribute("aria-pressed", String(builtin === this.builtin));
      if (label === focus) tab.focus();
    }
    if (library.readOnly) root.createEl("p", { text: "This template library version is read-only." });
    const list = root.createDiv({ cls: "arbor-template-grid" });
    const templates = library.list().filter(template => Boolean(template.builtin) === this.builtin);
    if (!templates.length) list.createEl("p", { text: "No custom templates yet. Save a branch from its card menu or duplicate a built-in." });
    for (const template of templates) {
      const tile = list.createEl("section", { cls: "arbor-template-tile" });
      tile.createEl("h4", { text: template.name });
      appendOutline(tile, template);
      const actions = tile.createDiv({ cls: "arbor-template-actions" });
      new ButtonComponent(actions).setButtonText("Insert…").setDisabled(!targets.length).onClick(() => {
        if (!this.pending) { this.selected = template; this.render(); }
      });
      const more = tile.createEl("details");
      more.createEl("summary", { text: "Manage" });
      const secondary = more.createDiv({ cls: "arbor-template-actions" });
      new ButtonComponent(secondary).setButtonText("Duplicate").setDisabled(library.readOnly).onClick(() => {
        void this.run(async () => { await library.duplicate(template.id); this.builtin = false; this.render("My templates"); });
      });
      const immutable = Boolean(template.builtin) || library.readOnly;
      new ButtonComponent(secondary).setButtonText("Rename").setDisabled(immutable).onClick(() => {
        if (this.pending) return;
        new TemplateNameModal(this.app, "Rename template", template.name, async name => {
          await library.rename(template.id, name);
          this.render("My templates");
        }).open();
      });
      const remove = new ButtonComponent(secondary).setButtonText("Delete…").setDisabled(immutable).onClick(() => {
        void this.run(async () => {
          if (!await new ArborConfirmModal(this.app, "Delete template?", `Remove “${template.name}” from the library? Notes already using it are unchanged.`, "Delete template").waitForChoice()) return;
          await library.remove(template.id);
          this.render("My templates");
        });
      });
      remove.buttonEl.setAttribute("aria-label", `Delete ${template.name}`);
    }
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
      choice.createEl("span", { text: "Include card text and links" });
      const preview = root.createDiv();
      const update = () => {
        this.includeText = checkbox.checked;
        preview.empty();
        appendOutline(preview, capturePreview(this.includeText));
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

  onClose(): void { this.active = false; this.stopViewport?.(); this.contentEl.empty(); }
}
