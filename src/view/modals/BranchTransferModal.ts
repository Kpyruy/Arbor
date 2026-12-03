import { ButtonComponent, FuzzySuggestModal, Modal, setIcon, type App } from "obsidian";
import { TransferDestinationExistsError } from "../../storage/BranchTransferCoordinator";

export interface BranchTransferChoice {
  name: string;
  folderPath: string;
  operation: "copy" | "move";
  format: "arbor" | "markdown";
  layout: "flat" | "nested";
}

export interface BranchTransferPreview {
  destinationPath: string;
  links: readonly { path: string; before: string; after: string }[];
  warnings: readonly string[];
  anchorCount: number;
}

interface BranchTransferModalOptions {
  defaultName: string;
  defaultFolder: string;
  blockCount: number;
  folders(): string[];
  preview(choice: BranchTransferChoice): Promise<BranchTransferPreview>;
  execute(choice: BranchTransferChoice, preview: BranchTransferPreview, confirmLinks: boolean): Promise<void>;
}

const folderLabel = (path: string) => path || "Vault root";

class TransferFolderPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private readonly paths: string[], private readonly choose: (path: string) => void) {
    super(app);
    this.setPlaceholder("Search vault folders…");
  }

  getItems(): string[] { return this.paths; }
  getItemText(path: string): string { return folderLabel(path); }
  onChooseItem(path: string): void { this.choose(path); }
}

export class BranchTransferModal extends Modal {
  private choice: BranchTransferChoice;
  private revision = 0;
  private closed = false;
  private submitted = false;
  private previewing = false;
  private reviewEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private previewButton!: ButtonComponent;
  private folderButton!: HTMLButtonElement;

  constructor(app: App, private readonly options: BranchTransferModalOptions) {
    super(app);
    this.choice = {
      name: options.defaultName, folderPath: options.defaultFolder,
      operation: "copy", format: "arbor", layout: "flat"
    };
  }

  onOpen(): void {
    this.modalEl.addClass("arbor-export-modal");
    this.modalEl.addClass("arbor-branch-transfer-modal");
    this.contentEl.empty();
    this.contentEl.createEl("h3", { cls: "arbor-transfer-title", text: "Transfer branch" });
    const count = this.options.blockCount;
    this.contentEl.createEl("p", { cls: "arbor-transfer-intro", text: `${count} ${count === 1 ? "card" : "cards"} in a new note. Attachments stay in place.` });
    this.addDestination();
    const choicesEl = this.contentEl.createDiv({ cls: "arbor-clean-export-choices" });
    this.addChoices(choicesEl, "Operation", "operation", [["copy", "Copy"], ["move", "Move"]]);
    this.addChoices(choicesEl, "Format", "format", [["arbor", "Arbor"], ["markdown", "Markdown"]]);
    const layoutEl = this.addChoices(choicesEl, "Markdown layout", "layout", [["flat", "Flat"], ["nested", "Nested outline"]]);
    layoutEl.addClass("arbor-clean-export-layout");
    layoutEl.hidden = this.choice.format !== "markdown";
    choicesEl.addEventListener("change", () => { layoutEl.hidden = this.choice.format !== "markdown"; });
    this.statusEl = this.contentEl.createDiv({ cls: "arbor-branch-transfer-status", attr: { role: "status", "aria-live": "polite" } });
    this.reviewEl = this.contentEl.createDiv({ cls: "arbor-branch-transfer-review" });
    const actions = this.contentEl.createDiv({ cls: "arbor-confirm-actions" });
    new ButtonComponent(actions).setButtonText("Cancel").onClick(() => this.close());
    this.previewButton = new ButtonComponent(actions).setButtonText("Review transfer").setCta()
      .onClick(() => { void this.review(); });
  }

  onClose(): void {
    this.closed = true;
    this.revision++;
    this.contentEl.empty();
  }

  private addDestination(): void {
    const fields = this.contentEl.createDiv({ cls: "arbor-transfer-fields" });
    const row = fields.createEl("label", { cls: "arbor-transfer-field" });
    row.createSpan({ text: "Note name" });
    const input = row.createEl("input", { attr: { type: "text", "aria-label": "Note name", placeholder: "Name for the new note" } });
    input.value = this.choice.name;
    input.addEventListener("input", () => {
      this.choice = { ...this.choice, name: input.value };
      this.invalidate();
    });

    const folder = fields.createDiv({ cls: "arbor-transfer-field" });
    folder.createSpan({ text: "Destination folder" });
    this.folderButton = folder.createEl("button", { cls: "arbor-transfer-folder", attr: { type: "button", "aria-haspopup": "dialog" } });
    const icon = this.folderButton.createSpan({ attr: { "aria-hidden": "true" } });
    setIcon(icon, "folder-open");
    const path = this.folderButton.createSpan({ cls: "arbor-transfer-folder-path" });
    const sync = () => {
      path.textContent = folderLabel(this.choice.folderPath);
      this.folderButton.setAttribute("aria-label", `Choose folder: ${path.textContent}`);
    };
    sync();
    this.folderButton.addEventListener("click", () => {
      if (this.closed || this.submitted) return;
      new TransferFolderPicker(this.app, ["", ...this.options.folders()], next => {
        if (this.closed || this.choice.folderPath === next) return;
        this.choice = { ...this.choice, folderPath: next };
        sync();
        this.invalidate();
      }).open();
    });
    folder.createSpan({ cls: "arbor-transfer-help", text: "Search for an existing vault folder, or choose Vault root." });
  }

  private addChoices<K extends "operation" | "format" | "layout">(
    parent: HTMLElement, label: string, key: K, values: readonly (readonly [BranchTransferChoice[K], string])[]
  ): HTMLElement {
    const group = parent.createDiv({ cls: "arbor-clean-export-group", attr: { role: "group", "aria-label": label } });
    group.createEl("strong", { text: label });
    for (const [value, text] of values) {
      const row = group.createEl("label", { cls: "arbor-clean-export-choice arbor-transfer-option" });
      const input = row.createEl("input", { attr: { type: "radio", name: `arbor-transfer-${key}`, value } });
      input.checked = this.choice[key] === value;
      input.addEventListener("change", () => {
        if (!input.checked) return;
        this.choice = { ...this.choice, [key]: value };
        this.invalidate();
      });
      row.createSpan({ cls: "arbor-transfer-radio-mark", attr: { "aria-hidden": "true" } });
      row.createSpan({ text });
    }
    return group;
  }

  private invalidate(): void {
    this.revision++;
    this.previewing = false;
    this.reviewEl.empty();
    if (this.statusEl.textContent) this.statusEl.textContent = "Review the updated choices before transferring.";
    this.previewButton.setDisabled(this.submitted);
  }

  private async review(): Promise<void> {
    if (this.closed || this.submitted || this.previewing) return;
    const choice = { ...this.choice, name: this.choice.name.trim(), folderPath: this.choice.folderPath.trim() };
    if (!choice.name) {
      this.statusEl.textContent = "Enter a note name.";
      return;
    }
    const revision = ++this.revision;
    this.previewing = true;
    this.reviewEl.empty();
    this.previewButton.setDisabled(true);
    this.statusEl.textContent = "Preparing preview…";
    try {
      const preview = await this.options.preview(choice);
      if (this.closed || revision !== this.revision) return;
      this.statusEl.textContent = "Review the destination and consequences, then confirm.";
      this.renderReview(choice, preview, revision);
    } catch (error) {
      if (!this.closed && revision === this.revision) this.showError(error);
    } finally {
      if (!this.closed && revision === this.revision) {
        this.previewing = false;
        this.previewButton.setDisabled(this.submitted);
      }
    }
  }

  private renderReview(choice: BranchTransferChoice, preview: BranchTransferPreview, revision: number): void {
    const root = this.reviewEl;
    root.createEl("h4", { text: "Review transfer" });
    root.createEl("p", { text: `Destination: ${preview.destinationPath}` });
    const destinationName = preview.destinationPath.split("/").pop();
    const requestedName = choice.name.endsWith(".md") ? choice.name : `${choice.name}.md`;
    if (destinationName !== requestedName) root.createEl("p", { text: "The destination name changed to avoid a collision. Check the suffix above." });
    root.createEl("p", { text: choice.operation === "move"
      ? "Move removes this branch from the source and leaves a link card. The destination includes a link back."
      : "Copy leaves the source and external references unchanged." });
    if (preview.anchorCount > 0) root.createEl("p", { text: `${preview.anchorCount} ordinary Markdown block anchors are required for exact links and will appear in the destination.` });
    for (const warning of preview.warnings) root.createEl("p", { text: warning });
    let consent: HTMLInputElement | undefined;
    if (choice.operation === "move" && preview.links.length > 0) {
      const details = root.createEl("details");
      details.createEl("summary", { text: `${preview.links.length} inbound reference changes — review details` });
      for (const link of preview.links) {
        details.createEl("h5", { text: link.path });
        details.createEl("pre", { text: `Before:\n${link.before}\n\nAfter:\n${link.after}` });
      }
      root.createEl("p", { text: "Without consent, external notes stay untouched and these references need manual updating. Links in binary files or plugin databases may not be found." });
      const label = root.createEl("label", { cls: "arbor-clean-export-choice" });
      consent = label.createEl("input", { attr: { type: "checkbox" } });
      consent.checked = false;
      label.createSpan({ text: "Also update the inbound references listed above" });
    }
    const action = new ButtonComponent(root).setButtonText(choice.operation === "move" ? "Move branch" : "Copy branch").setCta();
    if (choice.operation === "move") action.setWarning();
    action.onClick(async () => {
      if (this.closed || this.submitted || revision !== this.revision) return;
      this.submitted = true;
      this.revision++;
      this.previewButton.setDisabled(true);
      this.folderButton.disabled = true;
      this.contentEl.querySelectorAll("input").forEach(input => { input.disabled = true; });
      action.setDisabled(true);
      this.statusEl.textContent = "Transferring branch…";
      try {
        await this.options.execute(choice, preview, consent?.checked === true);
        if (!this.closed) this.close();
      } catch (error) {
        if (!this.closed) {
          if (error instanceof TransferDestinationExistsError) {
            this.submitted = false;
            this.folderButton.disabled = false;
            this.contentEl.querySelectorAll("input").forEach(input => { input.disabled = false; });
            this.previewButton.setDisabled(false);
          }
          this.showError(error);
        }
      }
    });
  }

  private showError(error: unknown): void {
    this.statusEl.textContent = error instanceof Error ? error.message : String(error);
  }
}
