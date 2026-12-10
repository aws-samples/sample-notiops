/**
 * 建案卡与账号 / 权限（2026-11-05，现网复现 + 客户报「填完了点创建，说没权限」）—— 渲染测试。
 *
 *   ① 服务目录按**选中的账号**拉，换账号就重拉（支持计划闸门按调用方账号判）；
 *   ②「该账号暂不可用」面板里留着账号下拉，选错账号能当场换；
 *   ③ 没有 `action:cases:create` 的用户不给表单，直接说清是哪项权限；
 *   ④ 被 BFF 门禁 403 掉的结果说清是哪道门，不再显示成「未执行：已取消」。
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatMessage, ProposedAction } from "./types";

vi.mock("./api/chat", async (orig) => ({
  ...(await orig<typeof import("./api/chat")>()),
  getSupportServices: vi.fn(),
}));

const chatApi = await import("./api/chat");
const Message = (await import("./components/Message")).default;

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const DEPLOY = "111122223333";
const MEMBER = "444455556666";
const ACCOUNTS = [{ accountId: MEMBER, accountName: "prod" }] as never;

const PARAMS = { subject: "RDS 连接超时", communication_body: "详细", service_code: "", category_code: "",
  severity_code: "normal", issue_type: "technical", language: "zh" };

const renderCase = (action: ProposedAction, extra: Record<string, unknown> = {}) => {
  const m: ChatMessage = { id: "m1", role: "assistant", text: "ok", ts: 1, actions: [action] };
  render(<Message m={m} onOpenSources={() => {}} onConfirmAction={vi.fn()} onCancelAction={vi.fn()}
    accounts={ACCOUNTS} deployAccount={DEPLOY} {...extra} />);
};

describe("服务目录跟着选中的账号走", () => {
  beforeEach(() => {
    vi.mocked(chatApi.getSupportServices).mockImplementation(async (_lang, acct) =>
      acct === MEMBER ? { services: [] } : { services: [], unavailable: "support_plan_required" });
  });

  it("默认部署账号：不带账号去拉；没有计划 → 面板里仍有账号下拉", async () => {
    renderCase({ type: "create_case_form", params: PARAMS });
    await screen.findByText(/支持计划不包含 AWS Support API/);
    expect(vi.mocked(chatApi.getSupportServices).mock.calls[0][1]).toBe("");
    expect(screen.getByRole("combobox")).toBeTruthy();
  });

  it("换到成员账号 → 按成员账号重拉，通了就回到正常表单", async () => {
    renderCase({ type: "create_case_form", params: PARAMS });
    const sel = await screen.findByRole("combobox");
    fireEvent.change(sel, { target: { value: MEMBER } });
    await waitFor(() => expect(vi.mocked(chatApi.getSupportServices).mock.calls.at(-1)?.[1]).toBe(MEMBER));
    expect(await screen.findByRole("button", { name: "预览" })).toBeTruthy();
    expect(screen.queryByText(/支持计划不包含 AWS Support API/)).toBeNull();
  });

  it("agent 盖了成员账号章 → 第一次就按成员账号拉", async () => {
    renderCase({ type: "create_case_form", params: PARAMS, account_id: MEMBER } as ProposedAction);
    await screen.findByRole("button", { name: "预览" });
    expect(vi.mocked(chatApi.getSupportServices).mock.calls[0][1]).toBe(MEMBER);
  });
});

describe("只读建案卡 / 写操作卡显示目标账号（审查 B-1）", () => {
  const REVIEW = { subject: "RDS 慢", communication_body: "x", service_code: "svc", service_name: "Svc",
    category_code: "c", severity_code: "normal", issue_type: "technical", language: "zh", service_matched: true };

  it("只读建案卡有账号下拉，默认 = agent 盖的章，确认时回传选中的账号", () => {
    const onConfirm = vi.fn();
    const m: ChatMessage = { id: "m1", role: "assistant", text: "ok", ts: 1,
      actions: [{ type: "create_case_review", params: REVIEW, account_id: MEMBER } as ProposedAction] };
    render(<Message m={m} onOpenSources={() => {}} onConfirmAction={onConfirm} onCancelAction={vi.fn()}
      accounts={ACCOUNTS} deployAccount={DEPLOY} />);
    const sel = screen.getByRole("combobox") as HTMLSelectElement;
    expect(sel.value).toBe(MEMBER);
    fireEvent.change(sel, { target: { value: DEPLOY } });
    fireEvent.click(screen.getByRole("button", { name: "确认创建" }));
    expect(onConfirm).toHaveBeenCalledWith(0, undefined, DEPLOY);
  });

  it("单账号部署（没有成员）不渲染下拉，确认时不传账号（宿主沿用 action.account_id）", () => {
    const onConfirm = vi.fn();
    const m: ChatMessage = { id: "m1", role: "assistant", text: "ok", ts: 1,
      actions: [{ type: "create_case_review", params: REVIEW } as ProposedAction] };
    render(<Message m={m} onOpenSources={() => {}} onConfirmAction={onConfirm} onCancelAction={vi.fn()}
      accounts={[] as never} deployAccount={DEPLOY} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "确认创建" }));
    expect(onConfirm).toHaveBeenCalledWith(0, undefined, undefined);
  });

  it("回复卡写明落在哪个账号（只显示、不给改）", () => {
    const m: ChatMessage = { id: "m1", role: "assistant", text: "ok", ts: 1,
      actions: [{ type: "add_communication", params: { case_id: "176", communication_body: "hi" },
                  account_id: MEMBER } as ProposedAction] };
    render(<Message m={m} onOpenSources={() => {}} onConfirmAction={vi.fn()} onCancelAction={vi.fn()}
      accounts={ACCOUNTS} deployAccount={DEPLOY} />);
    expect(screen.getByText(`${MEMBER} · prod`)).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("权限", () => {
  beforeEach(() => {
    vi.mocked(chatApi.getSupportServices).mockResolvedValue({ services: [] });
  });

  it("没有 action:cases:create → 不给表单，说清是哪项权限", () => {
    renderCase({ type: "create_case_form", params: PARAMS }, { canCreateCase: false });
    expect(screen.getByText(/action:cases:create/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "预览" })).toBeNull();
    expect(chatApi.getSupportServices).not.toHaveBeenCalled();
  });

  it("canCreateCase 未知（能力集没加载）→ 照常给表单（后端把关）", async () => {
    renderCase({ type: "create_case_form", params: PARAMS });
    expect(await screen.findByRole("button", { name: "预览" })).toBeTruthy();
  });

  it("角色门禁 403 → 写明缺哪项权限，不再是「已取消」", () => {
    renderCase({ type: "create_case_form", params: PARAMS, done: true,
      result: { ok: false, error: "forbidden", required: "action:cases:create" } });
    expect(screen.getByText(/没有「action:cases:create」这项权限/)).toBeTruthy();
    expect(screen.queryByText(/已取消/)).toBeNull();
  });

  it("账号可见性 403 → 写明是哪个账号", () => {
    renderCase({ type: "create_case_form", params: PARAMS, done: true,
      result: { ok: false, error: "account_forbidden", account: MEMBER } });
    expect(screen.getByText(new RegExp(`不能访问账号 ${MEMBER}`))).toBeTruthy();
  });

  it("目标账号角色缺 Support 写权限 → 指向 EnableSupportCaseWrite", () => {
    renderCase({ type: "create_case_form", params: PARAMS, done: true,
      result: { ok: false, code: "AccessDeniedException", message: "AccessDeniedException/AccessDeniedException" } });
    expect(screen.getByText(/EnableSupportCaseWrite=true/)).toBeTruthy();
  });

  it("真正点了取消（没有 result）仍显示「已取消」", () => {
    renderCase({ type: "create_case_form", params: PARAMS, done: true });
    expect(screen.getByText(/已取消/)).toBeTruthy();
  });
});
