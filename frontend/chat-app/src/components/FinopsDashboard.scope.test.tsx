/**
 * FinOps 看板的口径说明（2026-11-05 多账号审查 C-1）：BFF 一直返回 `orgOnlySections`，前端从不显示 ——
 * 选中成员账号时，预算 / 节省 / CE 异常 / RI·SP 覆盖率是全组织的数，挂在成员名下没有标注。
 *
 * 运行：cd frontend/chat-app && npx vitest run src/components/FinopsDashboard.scope.test.tsx
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { FinopsScopeNotice } from "./FinopsDashboard";
import type { FinopsDashboard } from "../api/finops";

const base = {} as FinopsDashboard;
beforeEach(() => cleanup());

describe("FinopsScopeNotice", () => {
  it("组织视图（没选账号）不显示", () => {
    const { container } = render(<FinopsScopeNotice data={{ ...base, orgOnlySections: ["budgetAlerts"] }} zh />);
    expect(container.textContent).toBe("");
  });

  it("组织内成员：说清哪些板块按账号过滤、哪些是组织合计、数据来自哪个账号", () => {
    render(<FinopsScopeNotice zh data={{ ...base, accountScope: "222222222222", costScopeSource: "payer",
      costDataSourceAccountId: "111122223333",
      orgOnlySections: ["budgetAlerts", "potentialSavings", "anomalies", "coverage"] }} />);
    const t = screen.getByRole("note").textContent || "";
    expect(t).toContain("已按账号 222222222222 过滤");
    expect(t).toContain("预算、潜在节省、CE 成本异常、RI/SP 覆盖率");
    expect(t).toContain("组织合计口径");
    expect(t).toContain("111122223333");
  });

  it("跨 Payer 成员用自己的账单：只有 DevOps Agent 费用是组织口径", () => {
    render(<FinopsScopeNotice zh={false} data={{ ...base, accountScope: "444455556666", costScopeSource: "member",
      costDataSourceAccountId: "444455556666", orgOnlySections: ["devOpsAgentCost"] }} />);
    const t = screen.getByRole("note").textContent || "";
    expect(t).toContain("account 444455556666's own bill");
    expect(t).toContain("DevOps Agent cost");
    expect(t).not.toContain("Budgets");
    expect(t).not.toContain("(from ");
  });

  it("组织外又拿不到凭证：直说下面的数不是这个账号的", () => {
    render(<FinopsScopeNotice zh data={{ ...base, accountScope: "444455556666", costScopeUnreachable: true,
      orgOnlySections: ["budgetAlerts"] }} />);
    expect(screen.getByRole("note").textContent).toContain("下面的成本数不是这个账号的");
  });
});
