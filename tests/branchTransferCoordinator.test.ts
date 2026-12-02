import { expect, it } from "vitest";
import { transferHarness } from "./helpers/transferHarness";

it("keeps recovery copy and refuses to replace source changed just after creation", async () => {
  const qa = transferHarness();
  qa.hooks.afterCreate = () => qa.notes.set("source.md", "External edit");
  const request = qa.prepare("move", true);
  await expect(qa.coordinator.execute(request)).rejects.toThrow(/changed.*new\.md/);
  expect(qa.notes.get("source.md")).toBe("External edit");
  expect(qa.notes.get("new.md")).toBe(request.destinationText);
  expect(qa.notes.get("links.md")).toBe("Before");
  expect(qa.records.get(request.operationId)?.phase).toBe("destination-written");
});

it("copies without touching source or unapproved inbound notes", async () => {
  const qa = transferHarness();
  await qa.coordinator.execute(qa.prepare("copy"));
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.notes.get("links.md")).toBe("Before");
  expect(qa.notes.has("new.md")).toBe(true);
});

it("completes a move but reports changed approved backlink notes without overwriting them", async () => {
  const qa = transferHarness();
  const request = qa.prepare("move", true);
  qa.notes.set("links.md", "Someone typed here");
  const result = await qa.coordinator.execute(request);
  expect(result.unresolvedLinks).toEqual(["links.md"]);
  expect(qa.notes.get("source.md")).toBe(request.source.after);
  expect(qa.notes.get("links.md")).toBe("Someone typed here");
  expect(qa.records.get(request.operationId)?.unresolvedLinks).toEqual(["links.md"]);
});

it("does not write anything when the supposedly available destination is already present", async () => {
  const qa = transferHarness();
  qa.notes.set("new.md", "Existing file");
  await expect(qa.coordinator.execute(qa.prepare("move"))).rejects.toThrow(/already exists/);
  expect(qa.notes.get("new.md")).toBe("Existing file");
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.records.size).toBe(0);
});

it("keeps the original source if the verified destination changes before the source write", async () => {
  const qa = transferHarness();
  qa.hooks.beforeCheckpoint = phase => { if (phase === "destination-written") qa.notes.set("new.md", "Other writer"); };
  await expect(qa.coordinator.execute(qa.prepare("move"))).rejects.toThrow(/changed/);
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.notes.get("new.md")).toBe("Other writer");
});
