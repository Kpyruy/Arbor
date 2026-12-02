import { TFile, type App } from "obsidian";
import { BranchTransferCoordinator } from "./BranchTransferCoordinator";
import { TransferJournalStore } from "./TransferJournal";

export function createVaultBranchTransfers(app: App, pluginDirectory: string): BranchTransferCoordinator {
  const { vault } = app;
  const note = (path: string): TFile => {
    const file = vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.path !== path) throw new Error(`"${path}" is not an available note.`);
    return file;
  };
  return new BranchTransferCoordinator({
    read: async path => {
      if (!vault.getAbstractFileByPath(path) && !await vault.adapter.exists(path)) return null;
      return vault.read(note(path));
    },
    create: async (path, text) => { await vault.create(path, text); },
    replace: async ({ path, before, after }) => {
      const file = note(path);
      const persisted = await vault.process(file, raw => {
        if (file.path !== path || raw !== before) throw new Error(`"${path}" changed. No overwrite was made.`);
        return after;
      });
      if (persisted !== after) throw new Error(`Could not verify "${path}".`);
    },
    trash: async (path, expected) => {
      const file = note(path);
      const modified = file.stat.mtime;
      if (await vault.read(file) !== expected || note(path) !== file || file.stat.mtime !== modified) throw new Error(`"${path}" changed.`);
      // Vault has no compare-and-trash API; Undo must never use permanent deletion.
      // eslint-disable-next-line obsidianmd/prefer-file-manager-trash-file -- A recoverable trash operation is part of the transfer safety contract.
      await vault.trash(file, false);
    }
  }, new TransferJournalStore(vault.adapter, `${pluginDirectory}/branch-transfers`));
}
