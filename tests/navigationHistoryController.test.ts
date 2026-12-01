import { expect, it, vi } from "vitest";
import { NavigationHistoryController } from "../src/view/navigation/NavigationHistoryController";
import type { NavigationCheckpoint } from "../src/view/navigation/NavigationHistory";

function fixture() {
  let point: NavigationCheckpoint = { blockId: "root", mode: "editor", zoom: 1, focusRootId: null, activeZoom: false, camera: { x: 20, y: 40, columns: [] } };
  const save = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const restore = vi.fn((checkpoint: NavigationCheckpoint) => {
    point = checkpoint;
    return Promise.resolve(true);
  });
  const history = new NavigationHistoryController({
    capture: () => point, exists: () => true, save, restore, changed: () => {},
    visit: id => { point = { ...point, blockId: id }; return true; }
  });
  return { history, save, restore, current: () => point };
}

it("keeps the Back target and selection if draft save fails", async () => {
  const { history, save, restore, current } = fixture();
  await history.jump("first");
  save.mockRejectedValueOnce(new Error("conflict"));
  await expect(history.go("back")).rejects.toThrow("conflict");
  expect(current().blockId).toBe("first");
  expect(history.canGo("back")).toBe(true);
  expect(history.canGo("forward")).toBe(false);
  expect(restore).not.toHaveBeenCalled();
});

it("does not restore an old checkpoint after a file switch while saving", async () => {
  const { history, save, restore } = fixture();
  await history.jump("first");
  let finish!: () => void;
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = history.go("back");
  history.reset();
  finish();
  expect(await pending).toBe(false);
  expect(restore).not.toHaveBeenCalled();
  expect(history.canGo("back")).toBe(false);
});

it("allows a search to reveal the selected card without adding a Back entry", async () => {
  const { history } = fixture();
  expect(await history.jump("root")).toBe(true);
  expect(history.canGo("back")).toBe(false);
});
