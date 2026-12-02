import { expect, it } from "vitest";
import { transferHarness } from "./helpers/transferHarness";

it("reports interrupted source commit on restart without auto-writing and resumes only when explicitly selected", async () => {
  const qa = transferHarness();
  const request = qa.prepare("move", true);
  qa.hooks.beforeCheckpoint = phase => { if (phase === "source-written") throw new Error("Stopped after source write"); };
  await expect(qa.coordinator.execute(request)).rejects.toThrow(/Stopped/);
  const restarted = qa.makeCoordinator();
  qa.hooks.beforeCheckpoint = undefined;
  const result = await restarted.recover();
  expect(result.pending.map(choice => [choice.operationId, choice.action])).toEqual([[request.operationId, "resume"]]);
  expect(qa.notes.get("links.md")).toBe("Before");
  await restarted.resume(request.operationId);
  expect(qa.notes.get("source.md")).toBe(request.source.after);
  expect(qa.notes.get("links.md")).toBe("After");
  expect((await restarted.recover()).pending).toEqual([]);
});

it("does not treat an unproven destination as plugin-owned after a crash", async () => {
  const qa = transferHarness();
  const request = qa.prepare("move");
  qa.hooks.beforeCheckpoint = phase => { if (phase === "destination-written") throw new Error("Stopped after create"); };
  await expect(qa.coordinator.execute(request)).rejects.toThrow(/Stopped/);
  const restarted = qa.makeCoordinator();
  expect((await restarted.recover()).pending[0].action).toBe("keep-copy");
  await restarted.keepCopy(request.operationId);
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.notes.get("new.md")).toBe(request.destinationText);
});

it("resumes interrupted Undo without deleting anything until source and backlink restoration are confirmed", async () => {
  const qa = transferHarness();
  const request = qa.prepare("move", true);
  await qa.coordinator.execute(request);
  qa.hooks.beforeCheckpoint = phase => { if (phase === "undo-source-restored") throw new Error("Stopped during Undo"); };
  await expect(qa.coordinator.undo(request.operationId)).rejects.toThrow(/Stopped/);
  expect(qa.notes.get("new.md")).toBe(request.destinationText);
  expect(qa.recoverable.size).toBe(0);
  qa.hooks.beforeCheckpoint = undefined;
  const restarted = qa.makeCoordinator();
  expect((await restarted.recover()).pending[0].action).toBe("resume");
  await restarted.resume(request.operationId);
  expect(qa.notes.get("source.md")).toBe(qa.sourceBefore);
  expect(qa.notes.get("links.md")).toBe("Before");
  expect(qa.recoverable.get("new.md")).toBe(request.destinationText);
});
