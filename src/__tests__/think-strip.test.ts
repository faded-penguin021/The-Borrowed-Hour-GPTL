import { describe, it, expect } from "vitest";
import { stripThinkBlocks, streamVisibleText, extractChatText } from "../llm/stream";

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

  it("applies to non-streamed chat completions", () => {
    expect(extractChatText({ choices: [{ message: { content: "<think>x</think>You wake." } }] })).toBe("You wake.");
  });
});
