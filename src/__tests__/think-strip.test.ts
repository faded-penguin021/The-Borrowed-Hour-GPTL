import { describe, it, expect } from "vitest";
import { stripThinkBlocks, removeThinkBlocks, streamVisibleText, extractChatText } from "../llm/stream";

describe("inline <think> reasoning is never prose (D-032)", () => {
  it("removes complete blocks, either tag spelling", () => {
    expect(stripThinkBlocks("<think>plan the scene</think>\n\nYou wake.")).toBe("You wake.");
    expect(stripThinkBlocks("<thinking>plan</thinking>You wake.")).toBe("You wake.");
  });

  it("drops reasoning whose opening tag the server omitted", () => {
    expect(stripThinkBlocks("plan the scene, check rule 1</think>You wake.")).toBe("You wake.");
  });

  it("withholds an unclosed block", () => {
    expect(stripThinkBlocks("<think>still planning")).toBe("");
  });

  it("leaves prose without tags untouched", () => {
    expect(stripThinkBlocks("The bars read 3 < 4.")).toBe("The bars read 3 < 4.");
  });

  it("holds back a fragment that could still become an opening tag", () => {
    expect(streamVisibleText("You wake. <thi")).toBe("You wake. ");
    expect(streamVisibleText("You wake. <")).toBe("You wake. ");
    expect(streamVisibleText("3 < 4")).toBe("3 < 4");
  });

  it("keeps the stream view a prefix of every later view", () => {
    const raw = "  <think>plan</think>\n\nYou wake. <think>aside</think> The ring is cold. 3 < 4.";
    let prev = "";
    for (let i = 1; i <= raw.length; i++) {
      const v = streamVisibleText(raw.slice(0, i));
      expect(v.startsWith(prev)).toBe(true);
      prev = v;
    }
    expect(removeThinkBlocks(raw).startsWith(prev)).toBe(true);
    expect(removeThinkBlocks(raw)).toBe("You wake.  The ring is cold. 3 < 4.");
  });

  it("leaves a continuation's leading whitespace alone when there is no block", () => {
    expect(removeThinkBlocks(" She turns.")).toBe(" She turns.");
    expect(streamVisibleText("\n\n")).toBe("");
    expect(streamVisibleText("\n\nShe")).toBe("\n\nShe");
  });

  it("applies to non-streamed chat completions", () => {
    expect(extractChatText({ choices: [{ message: { content: "<think>x</think>You wake." } }] })).toBe("You wake.");
  });
});
