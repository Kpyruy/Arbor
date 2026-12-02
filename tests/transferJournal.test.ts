import { expect, it } from "vitest";
import { TransferJournalStore, type TransferJournal } from "../src/storage/TransferJournal";

const record: TransferJournal = {
  operationId: "op-1", version: 1, phase: "prepared", operation: "copy", format: "markdown",
  source: { path: "Source.md", before: "Original", after: "Original" },
  destinationPath: "Out.md", destinationText: "Copy", confirmedLinks: [], unresolvedLinks: [], appliedLinks: []
};

function journalHarness() {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  let tear = false;
  let failRemove = "";
  const adapter = {
    exists: (path: string) => Promise.resolve(files.has(path) || directories.has(path)),
    mkdir: async (path: string) => { await Promise.resolve(); directories.add(path); },
    list: () => Promise.resolve({ files: [...files.keys()] }),
    read: (path: string) => Promise.resolve(files.get(path)!),
    write: async (path: string, value: string) => { await Promise.resolve(); files.set(path, tear ? value.slice(0, -8) : value); },
    remove: async (path: string) => {
      await Promise.resolve();
      if (path === failRemove) throw new Error("Interrupted cleanup");
      files.delete(path);
    }
  };
  return { files, store: new TransferJournalStore(adapter, "journals"), tearNext: () => { tear = true; },
    failRemoving: (path: string) => { failRemove = path; } };
}

it("restores the latest verified phase through the real alternating-slot store", async () => {
  const { store, files } = journalHarness();
  await store.put(record);
  await store.put({ ...record, phase: "destination-written" });
  await store.put({ ...record, phase: "complete" });
  expect(files.size).toBe(2);
  expect((await store.read("op-1"))?.phase).toBe("complete");
});

it("leaves a terminal checkpoint if cleanup stops halfway through deleting both slots", async () => {
  const { store, files, failRemoving } = journalHarness();
  await store.put({ ...record, phase: "destination-written" });
  await store.put({ ...record, phase: "complete", unresolvedLinks: ["Review.md"] });
  failRemoving("journals/op-1.1.json");
  await expect(store.retire("op-1")).rejects.toThrow("Interrupted cleanup");
  expect(files.has("journals/op-1.0.json")).toBe(false);
  expect(await store.read("op-1")).toMatchObject({ phase: "complete" });
  failRemoving("");
  await store.retire("op-1");
  expect((await store.scan()).unresolved).toEqual([{ operationId: "op-1", path: "Out.md", unresolvedLinks: ["Review.md"] }]);
});

it("retires only verified terminal journals and preserves link review without retaining note text", async () => {
  const { store, files } = journalHarness();
  await store.put({ ...record, operationId: "pending", phase: "destination-written" });
  await store.put({ ...record, operationId: "damaged" });
  files.set("journals/damaged.1.json", "not-json");
  await store.put({ ...record, operationId: "finished", phase: "destination-written" });
  await store.put({ ...record, operationId: "finished", phase: "complete", unresolvedLinks: ["Review.md"] });
  await store.put({ ...record, operationId: "undone", phase: "undone" });
  await store.put({ ...record, operationId: "kept", phase: "kept-copy" });
  await store.retire("pending");
  await store.retire("damaged");
  await store.retire("finished");
  await store.retire("undone");
  await store.retire("kept");
  expect(await store.read("finished")).toBeNull();
  expect(await store.read("undone")).toBeNull();
  expect(await store.read("kept")).toBeNull();
  expect(await store.read("pending")).toMatchObject({ phase: "destination-written" });
  expect((await store.scan()).invalid).toEqual(["damaged"]);
  const review = [...files].filter(([path]) => path.includes("/finished."));
  expect(review).toHaveLength(1);
  expect(review[0][1]).toContain("Review.md");
  expect(review[0][1]).not.toMatch(/Original|Copy/);
  expect((await store.scan()).unresolved).toEqual([{ operationId: "finished", path: "Out.md", unresolvedLinks: ["Review.md"] }]);
});

it("retains the last good slot and reports a torn, altered or future-version record read-only", async () => {
  const { store, files, tearNext } = journalHarness();
  await store.put(record);
  const good = files.get("journals/op-1.0.json");
  tearNext();
  await expect(store.put({ ...record, phase: "complete" })).rejects.toThrow(/verify/);
  expect(files.get("journals/op-1.0.json")).toBe(good);
  expect((await store.scan()).invalid).toEqual(["op-1"]);
  files.set("journals/op-1.1.json", good!.replace('"revision":0', '"revision":1').replace('"version":1', '"version":2'));
  const before = [...files];
  expect((await store.scan()).records).toEqual([]);
  expect((await store.scan()).invalid).toEqual(["op-1"]);
  expect([...files]).toEqual(before);
  files.set("journals/op-1.1.json", good!.replace('"revision":0', '"revision":1').replace('"Copy"', '"Altered"'));
  expect((await store.scan()).invalid).toEqual(["op-1"]);
});
