/**
 * 事件卡按**事件自己的账号**取详情、派调查（2026-11-05 多账号审查 A-1 / A-2）。
 *
 * 原 bug：Health 卡取详情一律用部署账号凭证（成员事件拿不到详情），「深入调查」「就此提问」
 * 一律派到看板账号 / 上一个会话的账号 —— org 视图里成员账号的事件被派到部署账号去查。
 *   · Health 卡：org 视图事件带 `account` → 用它；成员视角（看板选了账号）→ 用看板账号；
 *   · 收件箱卡：用记录里的 `n.account`，并把账号显示在卡片上。
 *
 * 运行：cd frontend/chat-app && npx vitest run src/components/NotificationsPanel.account.test.tsx
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const MEMBER = "444455556666";
const OTHER = "222222222222";
const now = Date.now();

const healthEvent = (arn: string, account?: string) => ({
  arn, service: "EC2", eventTypeCode: `AWS_EC2_${arn}`, category: "issue", region: "ap-northeast-1",
  statusCode: "open", scope: "ACCOUNT_SPECIFIC", startTime: now, lastUpdatedTime: now,
  ...(account ? { account } : {}),
});
let healthItems: ReturnType<typeof healthEvent>[] = [];
const inboxItems = [
  { id: "evt#a", ts: now, source: "CloudWatch Alarm", title: "成员账号 CPU 高", severity: "warn", read: false, account: MEMBER },
  { id: "evt#b", ts: now - 1000, source: "CloudWatch Alarm", title: "老记录没有账号", severity: "warn", read: false },
];

const detailSpy = vi.fn((_arn: string, _account?: string) => Promise.resolve({
  available: true, arn: _arn, startTime: now, lastUpdatedTime: now, description: "desc", affectedEntities: [],
}));
const dash = (items: ReturnType<typeof healthEvent>[]) => ({
  ok: true, available: true,
  serviceIssues: { items, moreCount: 0 },
  accountIssues: { items: [], moreCount: 0 },
  scheduledChanges: { items: [], moreCount: 0 },
});
let healthImpl: (account?: string) => Promise<unknown> = () => Promise.resolve(dash(healthItems));
vi.mock("../api/notifications", () => ({
  listNotifications: () => Promise.resolve({ ok: true, items: inboxItems, lastReadTs: 0 }),
  markRead: () => Promise.resolve(),
  getHealthDashboard: (account?: string) => healthImpl(account),
  getHealthEventDetail: (arn: string, account?: string) => detailSpy(arn, account),
}));
vi.mock("../api/eos", () => ({
  getEosDashboard: () => Promise.resolve(null),
  getEosOrgSummary: () => Promise.resolve({ rows: [] }),
}));

import NotificationsPanel from "./NotificationsPanel";
import InboxList from "./InboxList";

beforeEach(() => {
  cleanup(); detailSpy.mockClear();
  healthImpl = () => Promise.resolve(dash(healthItems));
});

describe("Health 请求：只认最后一次（审查 A-8(b)）", () => {
  it("org 视图那次慢、后返回，也不能盖掉成员账号的结果", async () => {
    const pending: Record<string, (v: unknown) => void> = {};
    healthImpl = (account = "") => new Promise((res) => { pending[account] = res; });
    const { rerender } = render(<NotificationsPanel onInvestigate={vi.fn()} onAsk={vi.fn()} accountId="" />);
    rerender(<NotificationsPanel onInvestigate={vi.fn()} onAsk={vi.fn()} accountId={MEMBER} />);
    await waitFor(() => expect(pending[MEMBER]).toBeTypeOf("function"));
    pending[MEMBER](dash([healthEvent("member-evt")]));
    await screen.findByText("AWS_EC2_member-evt");
    pending[""](dash([healthEvent("org-evt", OTHER)]));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("AWS_EC2_org-evt")).toBeNull();
    expect(screen.getByText("AWS_EC2_member-evt")).toBeTruthy();
  });
});

describe("Health 事件卡：账号跟着事件走", () => {
  it("org 视图：成员事件的详情与调查都用事件自己的账号", async () => {
    healthItems = [healthEvent("e1", OTHER)];
    const inv = vi.fn(), ask = vi.fn();
    render(<NotificationsPanel onInvestigate={inv} onAsk={ask} accountId="" />);
    await screen.findByText("AWS_EC2_e1");
    fireEvent.click(screen.getByRole("button", { name: /深入调查/ }));
    await waitFor(() => expect(inv).toHaveBeenCalled());
    expect(detailSpy).toHaveBeenCalledWith("e1", OTHER);
    expect(inv.mock.calls[0][2]).toEqual({ account: OTHER });
    fireEvent.click(screen.getByRole("button", { name: /就此提问/ }));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(ask.mock.calls[0][1]).toEqual({ account: OTHER });
  });

  it("成员视角：事件不带账号时用看板账号", async () => {
    healthItems = [healthEvent("e2")];
    const inv = vi.fn();
    render(<NotificationsPanel onInvestigate={inv} onAsk={vi.fn()} accountId={MEMBER} />);
    await screen.findByText("AWS_EC2_e2");
    fireEvent.click(screen.getByRole("button", { name: /深入调查/ }));
    await waitFor(() => expect(inv).toHaveBeenCalled());
    expect(detailSpy).toHaveBeenCalledWith("e2", MEMBER);
    expect(inv.mock.calls[0][2]).toEqual({ account: MEMBER });
  });

  it("部署账号视角、事件不带账号：不带账号（与改动前相同）", async () => {
    healthItems = [healthEvent("e3")];
    const inv = vi.fn();
    render(<NotificationsPanel onInvestigate={inv} onAsk={vi.fn()} accountId="" />);
    await screen.findByText("AWS_EC2_e3");
    fireEvent.click(screen.getByRole("button", { name: /深入调查/ }));
    await waitFor(() => expect(inv).toHaveBeenCalled());
    expect(detailSpy).toHaveBeenCalledWith("e3", "");
    expect(inv.mock.calls[0][2]).toEqual({ account: undefined });
  });
});

describe("收件箱事件卡：账号跟着记录走", () => {
  it("带账号的记录：卡片显示账号，调查 / 提问都带上它；老记录不带", async () => {
    const inv = vi.fn(), ask = vi.fn();
    render(<InboxList onInvestigate={inv} onAsk={ask} />);
    await screen.findByText("成员账号 CPU 高");
    expect(screen.getByText(MEMBER)).toBeTruthy();
    const invBtns = screen.getAllByRole("button", { name: /深入调查/ });
    const askBtns = screen.getAllByRole("button", { name: /就此提问/ });
    fireEvent.click(invBtns[0]);
    fireEvent.click(askBtns[0]);
    expect(inv.mock.calls[0][2]).toEqual({ deep: true, account: MEMBER });
    expect(ask.mock.calls[0][1]).toEqual({ account: MEMBER });
    fireEvent.click(invBtns[1]);
    expect(inv.mock.calls[1][2]).toEqual({ deep: true, account: undefined });
  });
});
