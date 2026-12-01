import { describe, expect, it } from "vitest";
import { NavigationHistory, type NavigationCheckpoint } from "../src/view/navigation/NavigationHistory";

const point = (blockId: string): NavigationCheckpoint => ({
  blockId, mode: "editor", zoom: 1, focusRootId: null, activeZoom: false,
  camera: { x: 20, y: 40, columns: [] }
});

describe("local navigation history", () => {
  it("drops forward only after a new successful jump", () => {
    const history = new NavigationHistory();
    history.record(point("root"), point("first"));
    const back = history.target("back", () => true)!;
    expect(back.checkpoint.blockId).toBe("root");
    history.move(back.index, point("first"));
    expect(history.target("forward", () => true)?.checkpoint.blockId).toBe("first");
    history.record(point("root"), point("second"));
    expect(history.target("forward", () => true)).toBeNull();
  });

  it("skips deleted entries, keeps the live camera for forward, and bounds history", () => {
    const history = new NavigationHistory(3);
    history.record(point("root"), point("first"));
    history.record(point("first"), point("second"));
    history.record(point("second"), point("third"));
    const back = history.target("back", id => id !== "second")!;
    expect(back.checkpoint.blockId).toBe("first");
    const live = point("third");
    live.camera.x = 275;
    history.move(back.index, live);
    expect(history.target("back", () => true)).toBeNull();
    expect(history.target("forward", id => id !== "second")?.checkpoint.camera.x).toBe(275);
    history.clear();
    expect(history.target("forward", () => true)).toBeNull();
  });
});
