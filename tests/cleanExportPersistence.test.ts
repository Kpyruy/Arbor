import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";
import type { TAbstractFile, TFile } from "obsidian";
import { describe, expect, it } from "vitest";

const compiled = buildSync({
  stdin: { contents: 'export { default } from "./src/main";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", external: ["obsidian", "html-to-image"]
});
const host = new Proxy({}, { get: () => class {} });
const module = { exports: {} };
runInNewContext(compiled.outputFiles[0].text, {
  module, exports: module.exports,
  require: (name: string) => name === "obsidian" ? host : {},
  document: { documentElement: { dir: "ltr" } }, window: {}
});
const { default: ArborPlugin } = module.exports as typeof import("../src/main");

function fixture() {
  const files = new Map<string, TFile>();
  const writes = new Map<string, string>();
  let data: unknown = { settings: { cardWidth: 350 }, managedPaths: ["Notes/A.md"] };
  let failCreate = false;
  const vault = {
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    create: async (path: string, text: string) => {
      if (failCreate) throw new Error("Vault write failed");
      writes.set(path, text);
      return makeFile(path);
    }
  };
  function makeFile(path: string): TFile {
    // Controlled vault file stub; the controller reads path, basename and parent.
    const file = {
      path, basename: path.split("/").at(-1)?.slice(0, -3), extension: "md",
      parent: { path: path.slice(0, path.lastIndexOf("/")) }
    // eslint-disable-next-line obsidianmd/no-tfile-tfolder-cast
    } as unknown as TFile;
    files.set(path, file);
    return file;
  }
  async function load() {
    const plugin = new ArborPlugin({} as never, {} as never);
    Object.assign(plugin, {
      app: { vault }, loadData: async () => structuredClone(data),
      saveData: async (value: unknown) => { data = structuredClone(value); }
    });
    await plugin.loadSettings();
    return plugin;
  }
  return {
    load, files, writes, a: makeFile("Notes/A.md"), b: makeFile("Notes/B.md"),
    failNextCreate: () => { failCreate = true; }, data: () => data
  };
}

describe("clean export layout persistence", () => {
  it("remembers a successful export per source note across plugin loads and forgets it on Flat", async () => {
    const { load, a, b, writes, data } = fixture();
    const plugin = await load();
    expect(plugin.getCleanExportLayout(a)).toBe("flat");
    await plugin.createCleanExportCopy(a, "- A", "nested");
    expect([...writes]).toEqual([["Notes/A — export.md", "- A"]]);
    expect(data()).toMatchObject({ settings: { cardWidth: 350 }, managedPaths: ["Notes/A.md"] });
    const reopened = await load();
    expect(reopened.getCleanExportLayout(a)).toBe("nested");
    expect(reopened.getCleanExportLayout(b)).toBe("flat");
    await reopened.createCleanExportCopy(a, "A", "flat");
    expect(writes.get("Notes/A — export 1.md")).toBe("A");
    expect((await load()).getCleanExportLayout(a)).toBe("flat");
    expect(writes.has(a.path)).toBe(false);
  });

  it("does not commit the layout if the copy could not be created", async () => {
    const { load, a, failNextCreate } = fixture();
    const plugin = await load();
    await plugin.createCleanExportCopy(a, "- A", "nested");
    failNextCreate();
    await expect(plugin.createCleanExportCopy(a, "A", "flat")).rejects.toThrow("Vault write failed");
    expect(plugin.getCleanExportLayout(a)).toBe("nested");
    expect((await load()).getCleanExportLayout(a)).toBe("nested");
  });

  it("moves saved layouts with file and folder renames, and discards them on delete", async () => {
    const { load, a, b, files } = fixture();
    const plugin = await load();
    await plugin.createCleanExportCopy(a, "- A", "nested");
    await plugin.createCleanExportCopy(b, "- B", "nested");
    files.delete(a.path);
    a.path = "Notes/Renamed.md";
    files.set(a.path, a);
    const fileRenamed = plugin["handleVaultRename"](a, "Notes/A.md");
    files.delete(b.path);
    b.path = "Moved/B.md";
    files.set(b.path, b);
    files.delete(a.path);
    a.path = "Moved/Renamed.md";
    files.set(a.path, a);
    const folderRenamed = plugin["handleVaultRename"]({ path: "Moved" } as TAbstractFile, "Notes");
    await Promise.all([fileRenamed, folderRenamed]);
    const reopened = await load();
    expect([reopened.getCleanExportLayout(a), reopened.getCleanExportLayout(b)]).toEqual(["nested", "nested"]);
    files.delete(a.path);
    await reopened["handleVaultDelete"](a);
    expect((await load()).getCleanExportLayout(a)).toBe("flat");
    expect((await load()).getCleanExportLayout(b)).toBe("nested");
  });
});
