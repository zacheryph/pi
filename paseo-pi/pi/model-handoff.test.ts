import { describe, expect, it, vi } from "vitest";
import { handoffAgentModel, type HandoffPiApi } from "./model-handoff.js";

function fixture() {
  const handlers = new Map<string, (event: any, ctx: any) => unknown>();
  const virtual = { provider: "agent", id: "dig", api: "pi-virtual" };
  const physical = { provider: "test", id: "physical", api: "test" };
  const ctx = {
    model: virtual,
    isIdle: () => true,
    modelRegistry: { find: vi.fn(() => physical) },
  };
  let thinking = "high";
  const pi = {
    on: (event: string, handler: (event: any, ctx: any) => unknown) => handlers.set(event, handler),
    getThinkingLevel: () => thinking,
    setThinkingLevel: vi.fn((level: string) => (thinking = level)),
    setModel: vi.fn(async (model: typeof physical) => {
      ctx.model = model;
      thinking = "off";
      return true;
    }),
  };
  let owns = true;
  const warn = vi.fn();
  handoffAgentModel(pi as unknown as HandoffPiApi, () => owns, warn);
  const emit = (name: string, event: object = {}) => handlers.get(name)?.(event, ctx);
  const answer = (stopReason = "stop") =>
    emit("message_end", {
      message: {
        role: "assistant",
        provider: "test",
        model: "physical",
        thinkingLevel: "high",
        stopReason,
      },
    });
  return { pi, ctx, virtual, emit, answer, warn, disown: () => (owns = false) };
}

describe("Paseo's agent-model startup handoff", () => {
  it("waits for final idle and preserves current thinking, then does nothing on later turns", async () => {
    const f = fixture();
    f.emit("before_agent_start");
    f.answer("toolUse");
    expect(f.pi.setModel).not.toHaveBeenCalled();
    f.answer();
    expect(f.pi.setModel).not.toHaveBeenCalled();
    await f.emit("agent_settled", { aborted: false });
    expect(f.pi.setModel).toHaveBeenCalledOnce();
    expect(f.pi.getThinkingLevel()).toBe("high");
    f.emit("before_agent_start");
    f.answer();
    await f.emit("agent_settled", { aborted: false });
    expect(f.pi.setModel).toHaveBeenCalledOnce();
  });

  it("keeps a thinking change made after the response instead of restoring the response's old level", async () => {
    const f = fixture();
    f.emit("before_agent_start");
    f.answer();
    f.pi.setThinkingLevel("medium");
    await f.emit("agent_settled", { aborted: false });
    expect(f.pi.getThinkingLevel()).toBe("medium");
  });

  it.each(["error", "aborted"])(
    "keeps the selection after a final %s, even with an earlier success",
    async (reason) => {
      const f = fixture();
      f.emit("before_agent_start");
      f.answer("toolUse");
      f.answer(reason);
      await f.emit("agent_settled", { aborted: reason === "aborted" });
      expect(f.pi.setModel).not.toHaveBeenCalled();
    },
  );

  it.each(["missing", "virtual", "no-answer", "not-idle", "changed-selection", "not-owned"])(
    "safely skips %s",
    async (why) => {
      const f = fixture();
      f.emit("before_agent_start");
      if (why !== "no-answer") f.answer();
      if (why === "missing") f.ctx.modelRegistry.find.mockReturnValue(undefined as never);
      if (why === "virtual") f.ctx.modelRegistry.find.mockReturnValue(f.virtual);
      if (why === "not-idle") f.ctx.isIdle = () => false;
      if (why === "changed-selection") f.ctx.model = { ...f.virtual, id: "assist" };
      if (why === "not-owned") f.disown();
      await f.emit("agent_settled", { aborted: false });
      expect(f.pi.setModel).not.toHaveBeenCalled();
    },
  );

  it.each(["false", "throw"])(
    "does not reset thinking when setModel returns %s",
    async (failure) => {
      const f = fixture();
      f.pi.setModel.mockImplementation(async () => {
        if (failure === "throw") throw new Error("auth unavailable");
        return false;
      });
      f.emit("before_agent_start");
      f.answer();
      await f.emit("agent_settled", { aborted: false });
      expect(f.ctx.model).toBe(f.virtual);
      expect(f.pi.setThinkingLevel).not.toHaveBeenCalled();
      expect(f.pi.getThinkingLevel()).toBe("high");
    },
  );
});
