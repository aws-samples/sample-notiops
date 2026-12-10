/**
 * `turn_account` 帧（2026-11-05 多账号审查 B-2）：这句话点名了另一个可见账号，BFF 把这一轮
 * 改问它，前端只改这条回复的账号徽标。
 *
 * 运行：cd frontend/chat-app && npx vitest run src/api/chat.routeEvent.test.ts
 */
import { describe, it, expect, vi } from "vitest";
import { routeEvent } from "./chat";

describe("turn_account 帧", () => {
  it("成员账号 / 部署账号（空串）都交给 onTurnAccount", () => {
    const onTurnAccount = vi.fn();
    routeEvent("turn_account", { account_id: "444455556666" }, { onTurnAccount });
    routeEvent("turn_account", { account_id: "" }, { onTurnAccount });
    expect(onTurnAccount.mock.calls).toEqual([["444455556666"], [""]]);
  });

  it("形状不对就不动，也不会被当成正文", () => {
    const onTurnAccount = vi.fn(), onToken = vi.fn();
    routeEvent("turn_account", {}, { onTurnAccount, onToken });
    routeEvent("turn_account", { account_id: 444 }, { onTurnAccount, onToken });
    expect(onTurnAccount).not.toHaveBeenCalled();
    expect(onToken).not.toHaveBeenCalled();
  });
});
