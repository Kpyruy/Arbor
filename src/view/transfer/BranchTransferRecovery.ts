import { ButtonComponent, Modal, type App } from "obsidian";
import type { BranchTransferCoordinator } from "../../storage/BranchTransferCoordinator";

export async function openBranchTransferRecovery(app: App, coordinator: BranchTransferCoordinator, current: () => boolean,
  resume: (id: string) => Promise<void>, showCompleted = false): Promise<Modal | null> {
  const { pending, invalid, unresolved } = await coordinator.recover();
  if (!current() || (!pending.length && !invalid.length && !(showCompleted && unresolved.length))) return null;
  const modal = new Modal(app);
  modal.contentEl.createEl("h3", { text: "Review branch transfers" });
  modal.contentEl.createEl("p", { text: "No interrupted transfer was resumed automatically." });
  for (const id of invalid) modal.contentEl.createEl("p", { text: `Journal ${id} is damaged or unsupported and was left untouched.` });
  for (const entry of unresolved) modal.contentEl.createEl("p", { text: `Review links for ${entry.path}: ${entry.unresolvedLinks.join(", ")}.` });
  for (const entry of pending) {
    const section = modal.contentEl.createDiv();
    section.createEl("strong", { text: `${entry.sourcePath} → ${entry.destinationPath}` });
    if (entry.action === "manual-review") {
      section.createEl("p", { text: "Files no longer match their recorded state. Review them manually; neither note will be overwritten." });
      continue;
    }
    const status = section.createEl("p", { attr: { role: "status" } });
    const keep = entry.action === "keep-copy";
    status.setText(keep ? "Finishing automatically could overwrite changes. Keep the existing files, or review them manually."
      : "The files match the recorded checkpoint. You can finish the interrupted operation.");
    const button = new ButtonComponent(section).setButtonText(keep ? "Keep files as-is" : "Resume transfer");
    button.onClick(async () => {
      if (!current() || button.buttonEl.disabled) return;
      button.setDisabled(true);
      try {
        if (keep) await coordinator.keepCopy(entry.operationId);
        else await resume(entry.operationId);
        status.setText(keep ? "Files kept unchanged." : "Transfer recovery completed.");
      } catch (error) {
        status.setText(error instanceof Error ? error.message : String(error));
        if (current()) button.setDisabled(false);
      }
    });
  }
  modal.open();
  return modal;
}
