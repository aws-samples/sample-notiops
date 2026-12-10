/**
 * 安全看板 TA 下钻按账号缓存（2026-11-05 多账号审查 A-7）。
 *
 * 原 bug：缓存只按 checkId 记（TA 的 checkId 全局相同）。在部署账号展开过一条检查，切到成员账号后
 * 同一条照样显示部署账号的被标记资源；点「调查」生成「flagged resource [部署账号的桶] in account
 * <成员>」，新会话派到成员账号去查别人的资源。
 *
 * 运行：cd frontend/chat-app && npx vitest run src/components/SecurityDashboard.account.test.tsx
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const MEMBER = "444455556666";
const calls: string[] = [];
vi.mock("../api/security", () => ({
  getTaCheckResources: (checkId: string, account = "") => {
    calls.push(`${account}#${checkId}`);
    const bucket = account ? "bucket-of-member" : "bucket-of-deploy";
    return Promise.resolve({ checkId, name: "S3 Bucket Permissions", metadataHeaders: [],
      resources: [{ status: "warning", region: "us-east-1", metadata: [bucket] }], total: 1 });
  },
  getSecurityDashboard: () => Promise.resolve({ ok: true }),
  getGuarddutyDashboard: () => Promise.resolve(null),
}));

import SecurityDashboard from "./SecurityDashboard";

const data = {
  ok: true,
  trustedAdvisor: { available: true, summary: { ok: 0, warning: 1, error: 0 },
    checks: [{ id: "Pfx0RwqBli", name: "S3 Bucket Permissions", status: "warning", flaggedCount: 1 }] },
};

beforeEach(() => { cleanup(); calls.length = 0; });

describe("TA 下钻按账号缓存", () => {
  it("切账号后不再显示上一个账号的被标记资源，调查也带上新账号自己的资源", async () => {
    const inv = vi.fn();
    const { rerender } = render(<SecurityDashboard dashboardId="ta-security" data={data as never}
      accountId="" onInvestigate={inv} />);
    fireEvent.click(screen.getByRole("button", { name: /S3 Bucket Permissions/ }));
    await screen.findByText(/bucket-of-deploy/);

    rerender(<SecurityDashboard dashboardId="ta-security" data={data as never}
      accountId={MEMBER} onInvestigate={inv} />);
    expect(screen.queryByText(/bucket-of-deploy/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /S3 Bucket Permissions/ }));
    await screen.findByText(/bucket-of-member/);
    expect(calls).toEqual(["#Pfx0RwqBli", `${MEMBER}#Pfx0RwqBli`]);

    const btns = screen.getAllByRole("button", { name: "调查" });
    fireEvent.click(btns[btns.length - 1]);
    await waitFor(() => expect(inv).toHaveBeenCalled());
    const prompt = String(inv.mock.calls[0][0]);
    expect(prompt).toContain("bucket-of-member");
    expect(prompt).toContain(`account ${MEMBER}`);
    expect(prompt).not.toContain("bucket-of-deploy");
  });

  it("切回原账号：用回那个账号自己的缓存，不重拉", async () => {
    const { rerender } = render(<SecurityDashboard dashboardId="ta-security" data={data as never} accountId="" />);
    fireEvent.click(screen.getByRole("button", { name: /S3 Bucket Permissions/ }));
    await screen.findByText(/bucket-of-deploy/);
    rerender(<SecurityDashboard dashboardId="ta-security" data={data as never} accountId={MEMBER} />);
    rerender(<SecurityDashboard dashboardId="ta-security" data={data as never} accountId="" />);
    fireEvent.click(screen.getByRole("button", { name: /S3 Bucket Permissions/ }));
    fireEvent.click(screen.getByRole("button", { name: /S3 Bucket Permissions/ }));
    await screen.findByText(/bucket-of-deploy/);
    expect(calls).toEqual(["#Pfx0RwqBli"]);
  });
});
