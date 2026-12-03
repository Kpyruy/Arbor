import { build } from "esbuild";
import type { App, TFile } from "obsidian";
import { expect, it } from "vitest";
import { transferHarness } from "./helpers/transferHarness";

it("keeps an undone transfer destination recoverable independently of deletion preferences", async () => {
  const result = await build({
    stdin: {
      contents: 'export { createVaultBranchTransfers } from "./src/storage/vaultBranchTransfers"; export { TFile } from "obsidian";',
      resolveDir: process.cwd()
    },
    bundle: true, write: false, format: "esm", platform: "node",
    plugins: [{ name: "transfer-vault-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "host" }));
      builder.onLoad({ filter: /.*/, namespace: "host" }, () => ({ contents: "export class TFile {}", loader: "js" }));
    } }]
  });
  const { createVaultBranchTransfers, TFile: HostFile } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  ) as typeof import("../src/storage/vaultBranchTransfers") & { TFile: new () => TFile };
  const { notes, prepare, sourceBefore } = transferHarness();
  const files = new Map<string, TFile>();
  const folders = new Set<string>();
  const getFile = (path: string) => {
    if (!notes.has(path)) return null;
    if (!files.has(path)) files.set(path, Object.assign(new HostFile(), { path, stat: { mtime: 1 } }));
    return files.get(path)!;
  };
  const read = async (path: string) => notes.get(path)!;
  const app = { vault: {
    getAbstractFileByPath: getFile,
    read: (file: TFile) => read(file.path),
    create: async (path: string, text: string) => { notes.set(path, text); },
    adapter: {
      exists: async (path: string) => notes.has(path) || folders.has(path),
      mkdir: async (path: string) => { folders.add(path); },
      read,
      write: async (path: string, text: string) => { notes.set(path, text); },
      trashLocal: async (path: string) => {
        notes.set(`.trash/${path}`, await read(path));
        notes.delete(path);
      }
    }
  } } as unknown as App;
  const coordinator = createVaultBranchTransfers(app, "custom-config/plugins/arbor");
  const request = prepare("copy");
  await coordinator.execute(request);
  await coordinator.undo(request.operationId);
  expect(notes.has(request.destinationPath)).toBe(false);
  expect(notes.get(`.trash/${request.destinationPath}`)).toBe(request.destinationText);
  expect(notes.get(request.source.path)).toBe(sourceBefore);
  await coordinator.redo(request.operationId);
  expect(notes.get(request.destinationPath)).toBe(request.destinationText);
});
