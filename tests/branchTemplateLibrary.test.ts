import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { BranchTemplateLibrary } from "../src/templates/BranchTemplateLibrary";
import { captureTemplate } from "../src/model/branchTemplates";
import { deferred, fixtureTree } from "./helpers/arborFixtures";

const custom = () => captureTemplate(fixtureTree(), "first", "Source.md", { includeText: true, id: "custom", name: "My outline" });

it("isolates malformed trees and never writes an unsupported library version", async () => {
  const initial = custom();
  const cycle = { ...initial, id: "cycle", blocks: [...initial.blocks, { id: "loop", parentId: "loop", order: 0, content: "", after: "" }] };
  const duplicate = { ...initial, id: "bad-id", blocks: [...initial.blocks, initial.blocks[1]] };
  const orphan = { ...initial, id: "orphan", blocks: [initial.blocks[0], { ...initial.blocks[1], parentId: "missing" }] };
  let stored: unknown = { version: 1, templates: [cycle, initial, duplicate, orphan] };
  const library = new BranchTemplateLibrary(stored, async next => { await Promise.resolve(); stored = next; });
  expect(library.list().filter(t => !t.builtin).map(t => t.id)).toEqual(["custom"]);
  const renamed = { ...initial, name: "Renamed" };
  await library.save(renamed);
  expect((stored as { templates: unknown[] }).templates).toEqual(expect.arrayContaining([cycle, renamed, duplicate, orphan]));

  const future = { version: 2, templates: [initial], extra: "retain" };
  const untouched = new BranchTemplateLibrary(future, () => { throw Error("Unexpected write"); });
  await expect(untouched.save(renamed)).rejects.toThrow(/version/i);
  expect(untouched.readOnly).toBe(true);
});

it("does not resurrect a duplicate saved ID after deletion and restart", async () => {
  let stored: unknown = { version: 1, templates: [custom(), { ...custom(), name: "Duplicate entry" }] };
  const load = () => new BranchTemplateLibrary(stored, async next => { await Promise.resolve(); stored = next; });
  await load().remove("custom");
  expect(load().list().filter(t => !t.builtin)).toEqual([]);
});

it("duplicates the built-in without editing or deleting it, and publishes only saved writes", async () => {
  let stored: unknown;
  let fail = false;
  const library = new BranchTemplateLibrary(undefined, async next => {
    await Promise.resolve();
    if (fail) throw Error("Disk unavailable");
    stored = next;
  });
  const builtIn = library.list().find(t => t.builtin)!;
  expect(builtIn.blocks.map(b => b.content)).toEqual(["Thesis", "Arguments", "Examples", "Conclusion"]);
  await expect(library.remove(builtIn.id)).rejects.toThrow(/built-in/i);
  await expect(library.save({ ...builtIn, name: "Tampered" })).rejects.toThrow(/built-in/i);
  const copy = await library.duplicate(builtIn.id, "Personal outline");
  expect(copy).toMatchObject({ name: "Personal outline", blocks: builtIn.blocks });
  expect(copy.builtin).toBeUndefined();
  expect((stored as { templates: unknown[] }).templates).toEqual([copy]);
  fail = true;
  await expect(library.remove(copy.id)).rejects.toThrow("Disk unavailable");
  expect(library.list()).toContainEqual(copy);
  fail = false;
  await library.remove(copy.id);
  expect(library.list()).toEqual([builtIn]);
});

const compiled = buildSync({
  stdin: { contents: 'export { default } from "./src/main";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", external: ["obsidian", "html-to-image"]
});
const module = { exports: {} };
runInNewContext(compiled.outputFiles[0].text, {
  module, exports: module.exports,
  require: (name: string) => name === "obsidian" ? new Proxy({}, { get: () => class {} }) : {},
  document: { documentElement: { dir: "ltr" } }, window: {}
});
const { default: ArborPlugin } = module.exports as typeof import("../src/main");

it("writes settings and templates through one queue, keeping both after reload", async () => {
  let data: unknown = { settings: { cardWidth: 350 }, managedPaths: ["Notes/A.md"], lastSeenReleaseVersion: "0.3.2" };
  const firstStarted = deferred<void>();
  const releaseFirst = deferred<void>();
  let writes = 0;
  async function load() {
    const plugin = new ArborPlugin({} as never, {} as never);
    Object.assign(plugin, {
      loadData: () => Promise.resolve(structuredClone(data)),
      saveData: async (value: unknown) => {
        const snapshot = structuredClone(value);
        if (++writes === 1) { firstStarted.resolve(); await releaseFirst.promise; }
        data = snapshot;
      }
    });
    await plugin.loadSettings();
    return plugin;
  }
  const plugin = await load();
  const saving = plugin.getBranchTemplates().save(custom());
  await firstStarted.promise;
  plugin.settings.cardWidth = 475;
  const settings = plugin.saveSettings();
  releaseFirst.resolve();
  await Promise.all([saving, settings]);
  const restarted = await load();
  expect(restarted.settings.cardWidth).toBe(475);
  expect(restarted.getBranchTemplates().list().filter(t => !t.builtin)).toEqual([custom()]);
  expect(data).toMatchObject({ managedPaths: ["Notes/A.md"], lastSeenReleaseVersion: "0.3.2" });
});

it("preserves an opaque future library in plugin data when writing unrelated settings", async () => {
  const future = { version: 7, templates: [{ mixed: ["format", 7] }] };
  let data: unknown;
  const plugin = new ArborPlugin({} as never, {} as never);
  Object.assign(plugin, {
    loadData: () => Promise.resolve({ settings: { cardWidth: 350 }, branchTemplates: future }),
    saveData: async (value: unknown) => { await Promise.resolve(); data = structuredClone(value); }
  });
  await plugin.loadSettings();
  expect(plugin.getBranchTemplates().readOnly).toBe(true);
  plugin.settings.cardWidth = 475;
  await plugin.saveSettings();
  expect(data).toMatchObject({ settings: { cardWidth: 475 }, branchTemplates: future });
});
