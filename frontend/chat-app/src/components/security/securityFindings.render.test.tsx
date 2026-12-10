/**
 * 安全日报 · 高危发现列表 + 安全服务设置页（渲染测试，API 打桩）。
 *
 * 钉住：
 *   ① 读不到数据不能显示成「没有高危发现」（账号级失败、刷新失败、加载失败各有提示）
 *   ② 一行一组：Inspector 显示漏洞编号（含 GHSA），攻击序列去掉 AttackSequence: 前缀
 *   ③ 只显示例外：存量不写「存量」，没有依据的行「依据」列是空的；没接入的账号标「未接入」
 *   ④ 「另有 High N 条」只在 N>0 时出现
 *   ⑤ 设置页：两个服务默认 Critical；账号号不合法时保存按钮给原因；识别结果点「使用」才填进表单
 *   ⑥ 忽略清单：已忽略的默认收起、「已忽略 N」切换；抽屉里的「忽略」只给管理员；
 *      设置页 ⑦ 一行一条规则、7 天内到期标出来、抽屉里看审计和撤销（要再点一次确认）
 *
 * 运行：cd frontend/chat-app && npx vitest run src/components/security
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

import type { SecFindingRow, SecFindingsData, SecIgnoreRule, SecSettingsData } from "../../api/securityFindings";

const api = vi.hoisted(() => ({
  getSecurityFindings: vi.fn(),
  refreshSecurityFindings: vi.fn(),
  getSecuritySettings: vi.fn(),
  saveSecuritySettings: vi.fn(),
  detectSecurityAdmins: vi.fn(),
  testSecurityDigest: vi.fn(),
  listSecurityIgnores: vi.fn(),
  createSecurityIgnore: vi.fn(),
  revokeSecurityIgnore: vi.fn(),
}));
vi.mock("../../api/securityFindings", () => api);

import SecurityFindingsPanel from "./SecurityFindingsPanel";
import SecuritySettingsView from "./SecuritySettingsView";

const MEM = "333333333333";
const STRANGER = "444455556666";

function row(p: Partial<SecFindingRow>): SecFindingRow {
  return {
    key: `${MEM}#k`, groupKey: "k", accountId: MEM, accountName: "prod", onboarded: true,
    service: "inspector", level: "CRITICAL", score: 9.8, title: "t", type: "PACKAGE_VULNERABILITY",
    vulnerabilityId: "", packageName: "", fixedIn: "", regions: ["us-east-1"], resourceCount: 1,
    resources: [{ type: "AWS_LAMBDA_FUNCTION", id: "arn:fn", name: "fn-1", region: "us-east-1" }],
    findingCount: 1, createdAt: "2026-11-20T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-01T00:00:00Z", exploitAvailable: "", fixAvailable: "", cvss: null, epss: null,
    publicReachable: "unknown", runtimeReachable: "unknown", isAttackSequence: false, signalCount: 0,
    sample: false, cls: "backlog", reasons: [], ips: [], consoleUrl: "", description: "",
    ...p,
  };
}

function data(p: Partial<SecFindingsData> = {}): SecFindingsData {
  const rows = p.rows ?? [
    row({ key: "a", vulnerabilityId: "CVE-2026-0001", packageName: "openssl", resourceCount: 12,
      resources: [{ type: "AWS_EC2_INSTANCE", id: "i-1", name: "web", region: "us-east-1" }],
      exploitAvailable: "YES", publicReachable: "yes", cls: "new" }),
    row({ key: "b", vulnerabilityId: "GHSA-aaaa-bbbb-cccc", packageName: "certifi" }),
    row({ key: "c", service: "guardduty", type: "AttackSequence:IAM/CompromisedCredentials", isAttackSequence: true,
      signalCount: 5, resources: [{ type: "AttackSequence", id: "x", name: "x", region: "us-east-1" }],
      accountId: STRANGER, accountName: "sandbox", onboarded: false, sample: true, cls: "changed",
      reasons: ["severity_up"] }),
  ];
  return {
    ok: true, configured: true, lastAttempt: null,
    thresholds: { guardduty: "CRITICAL", inspector: "CRITICAL" },
    run: {
      runId: "r1", startedAt: "2026-12-01T00:00:00Z", finishedAt: "2026-12-01T00:01:00Z", trigger: "manual",
      status: "ok", windowStart: "", baseline: false,
      services: [
        { service: "guardduty", admin_account: "111111111111", account_state: "ok", threshold: "CRITICAL" },
        { service: "inspector", admin_account: "111111111111", account_state: "ok", threshold: "CRITICAL" },
      ],
      regions: [
        { service: "guardduty", region: "us-east-1", status: "ok", findings: 1 },
        { service: "inspector", region: "us-east-1", status: "ok", findings: 2 },
        { service: "inspector", region: "eu-west-1", status: "access_denied", findings: 0 },
      ],
      normalize: {},
    },
    coverage: { orgId: "o-example", orgError: "", orgAccounts: 3, outsideOrg: [], unonboardedWithFindings: [STRANGER],
      excludedUnonboardedFindings: 0, restricted: false },
    counts: { groups: rows.length, findings: rows.length, byClass: { new: 1, changed: 1, backlog: 1 },
      byLevel: { CRITICAL: rows.length }, byService: { guardduty: 1, inspector: 2 } },
    belowThreshold: { service: "guardduty", level: "HIGH", count: 2 },
    rows, truncated: false, accountNames: {},
    ...p,
  };
}

beforeEach(() => {
  cleanup();
  Object.values(api).forEach((f) => f.mockReset());
  api.listSecurityIgnores.mockResolvedValue({ ok: true, rules: [], audit: [], now: "2026-12-01T00:00:00Z" });
});

describe("高危发现列表", () => {
  it("一行一组：漏洞编号 / GHSA / 攻击序列去前缀；只显示例外", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText("CVE-2026-0001")).toBeTruthy();
    expect(screen.getByText("GHSA-aaaa-bbbb-cccc")).toBeTruthy();
    expect(screen.getByText("IAM/CompromisedCredentials")).toBeTruthy();
    expect(screen.queryByText("AttackSequence:IAM/CompromisedCredentials")).toBeNull();
    // 依据：有利用代码 + 公网可达只在第一行；样例只在攻击序列那行
    const rowA = document.querySelector('[data-key="a"]')!;
    expect(rowA.textContent).toContain("有利用代码");
    expect(rowA.textContent).toContain("公网可达");
    expect(rowA.textContent).toContain("12 台 EC2");
    const rowB = document.querySelector('[data-key="b"]')!;
    expect(rowB.textContent).not.toContain("存量");
    expect(rowB.textContent).not.toContain("有利用代码");
    const rowC = document.querySelector('[data-key="c"]')!;
    expect(rowC.textContent).toContain("未接入");
    expect(rowC.textContent).toContain("样例");
    expect(rowC.textContent).toContain("变化");
    // 「另有 High」与区域失败
    expect(screen.getByText(/GuardDuty 另有 高 2 条未达门槛/)).toBeTruthy();
    expect(screen.getByText("1 个区域读取失败")).toBeTruthy();
  });

  it("点一行打开抽屉，显示判断依据", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecurityFindingsPanel />);
    fireEvent.click(await screen.findByText("CVE-2026-0001"));
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).toContain("判断依据");
    expect(dlg.textContent).toContain("公网可达");
    expect(dlg.textContent).toContain("web");
  });

  it("没有行但全部区域都失败 → 不说「没有高危发现」", async () => {
    const d = data({ rows: [] });
    d.run!.regions = d.run!.regions.map((r) => ({ ...r, status: "access_denied" as const }));
    api.getSecurityFindings.mockResolvedValue(d);
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText("一个区域都没读成功")).toBeTruthy();
    expect(screen.queryByText("没有达到门槛的活跃 finding")).toBeNull();
  });

  it("委派管理员没接入 → 账号级错误提示", async () => {
    const d = data({ rows: [] });
    d.run!.services[0] = { ...d.run!.services[0], account_state: "not_onboarded" };
    api.getSecurityFindings.mockResolvedValue(d);
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText("GuardDuty：没读到任何数据")).toBeTruthy();
    expect(screen.getByText(/委派管理员账号未接入 NotiOps/)).toBeTruthy();
  });

  it("最近一次刷新失败 → 提示仍在看上一份", async () => {
    api.getSecurityFindings.mockResolvedValue(data({
      lastAttempt: { run_id: "r2", status: "error", error_code: "AccessDenied", started_at: "2026-12-01T01:00:00Z" },
    }));
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText("最近一次刷新失败")).toBeTruthy();
  });

  it("加载失败 → 说明不代表没有发现；没配置 → 引导去设置", async () => {
    api.getSecurityFindings.mockResolvedValue({ ok: false, code: "http_500" });
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText(/这不代表没有高危发现/)).toBeTruthy();
    cleanup();
    api.getSecurityFindings.mockResolvedValue(data({ configured: false, run: null, rows: [] }));
    render(<SecurityFindingsPanel />);
    expect(await screen.findByText("还没设置委派管理员账号")).toBeTruthy();
  });

  it("立即刷新 → 调异步刷新接口", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    api.refreshSecurityFindings.mockResolvedValue({ ok: true, accepted_at: "x" });
    render(<SecurityFindingsPanel />);
    fireEvent.click(await screen.findByText("立即刷新"));
    await waitFor(() => expect(api.refreshSecurityFindings).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("正在从委派管理员账号拉取")).toBeTruthy();
  });
});

function settings(p: Partial<SecSettingsData["settings"]> = {}): SecSettingsData {
  return {
    ok: true, saved: true, deployAccount: "222222222222",
    choices: { guardduty: ["CRITICAL", "HIGH", "MEDIUM", "LOW"], inspector: ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL"] },
    settings: {
      guardduty_admin: "", inspector_admin: "", guardduty_threshold: "CRITICAL", inspector_threshold: "CRITICAL",
      include_unonboarded: true, show_account_names: true, show_ips_arns: false, regions: [], collect_enabled: true,
      digest_enabled: false, digest_time: "09:30", digest_tz: "Asia/Shanghai", digest_weekdays: [0, 1, 2, 3, 4, 5, 6],
      digest_targets: [], digest_max_items: 10, digest_send_when_empty: true,
      updated_at: "", updated_by: "", ...p,
    },
    detect: {
      status: "ok", finished_at: "2026-12-01T00:00:00Z", probed_accounts: ["222222222222"], regions: ["us-east-1"],
      services: {
        guardduty: { suggested: "111111111111", candidates: [{ account_id: "111111111111", regions: ["us-east-1"],
          onboarded: false, delegated_for_service: true }] },
        inspector: { suggested: "", candidates: [] },
      },
    },
  };
}

describe("安全服务设置页", () => {
  it("默认 Critical；识别结果点「使用」才填进表单；保存带上全部字段", async () => {
    api.getSecuritySettings.mockResolvedValue(settings());
    api.getSecurityFindings.mockResolvedValue(data());
    api.saveSecuritySettings.mockImplementation(async (s) => ({ ok: true, settings: { ...settings().settings, ...s } }));
    render(<SecuritySettingsView />);
    const gd = await screen.findByLabelText("GuardDuty delegated admin") as HTMLInputElement;
    expect(gd.value).toBe("");
    const pressed = Array.from(document.querySelectorAll('button[aria-pressed="true"]')).map((b) => b.textContent);
    expect(pressed.filter((t) => t === "≥ 严重").length).toBe(2);
    expect(screen.getByText(/这个账号还没接入 NotiOps/)).toBeTruthy();
    expect(screen.getByText(/没找到委派管理员/)).toBeTruthy();
    fireEvent.click(screen.getByText("使用"));
    expect(gd.value).toBe("111111111111");
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => expect(api.saveSecuritySettings).toHaveBeenCalledTimes(1));
    const body = api.saveSecuritySettings.mock.calls[0][0];
    expect(body.guardduty_admin).toBe("111111111111");
    expect(body.inspector_admin).toBe("111111111111");  // 默认两个服务用同一个账号
    expect(body.guardduty_threshold).toBe("CRITICAL");
    expect(body.include_unonboarded).toBe(true);
    expect(await screen.findByText("已保存。")).toBeTruthy();
  });

  it("账号号不合法 → 字段报错、保存按钮给原因且不发请求", async () => {
    api.getSecuritySettings.mockResolvedValue(settings());
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecuritySettingsView />);
    const gd = await screen.findByLabelText("GuardDuty delegated admin");
    fireEvent.change(gd, { target: { value: "12345" } });
    expect(screen.getByText("要填 12 位账号号")).toBeTruthy();
    const save = screen.getByText("保存").closest("button")!;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(api.saveSecuritySettings).not.toHaveBeenCalled();
  });

  it("日报：启用但没有目标 → 不能保存；加一个飞书目标并保存后带上全部日报字段", async () => {
    api.getSecuritySettings.mockResolvedValue(settings({ guardduty_admin: "111111111111", inspector_admin: "111111111111" }));
    api.getSecurityFindings.mockResolvedValue(data());
    api.saveSecuritySettings.mockImplementation(async (s) => ({ ok: true, settings: { ...settings().settings, ...s } }));
    render(<SecuritySettingsView />);
    fireEvent.click(await screen.findByText("启用每日日报"));
    expect(screen.getByText("启用前先添加至少一个投递目标")).toBeTruthy();
    expect(screen.getByText("保存").closest("button")!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByText("添加投递目标"));
    const chat = screen.getByLabelText("target 1 chat id");
    fireEvent.change(chat, { target: { value: "oc_bad" } });
    expect(screen.getByText("飞书群 chat_id 以 oc_ 开头")).toBeTruthy();
    fireEvent.change(chat, { target: { value: "oc_0123456789abcdef" } });
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => expect(api.saveSecuritySettings).toHaveBeenCalledTimes(1));
    const body = api.saveSecuritySettings.mock.calls[0][0];
    expect(body.digest_enabled).toBe(true);
    expect(body.digest_targets).toEqual([{ platform: "feishu", chat_id: "oc_0123456789abcdef", locale: "zh", accounts: "*" }]);
    expect(body.digest_time).toBe("09:30");
  });

  it("日报：钉钉目标可填 openConversationId（可留空并给提示），只能有一个钉钉目标", async () => {
    api.getSecuritySettings.mockResolvedValue(settings({ guardduty_admin: "111111111111", inspector_admin: "111111111111" }));
    api.getSecurityFindings.mockResolvedValue(data());
    api.saveSecuritySettings.mockImplementation(async (s) => ({ ok: true, settings: { ...settings().settings, ...s } }));
    render(<SecuritySettingsView />);
    fireEvent.click(await screen.findByText("添加投递目标"));
    fireEvent.change(screen.getByLabelText("target 1 platform"), { target: { value: "dingtalk" } });
    const chat = screen.getByLabelText("target 1 chat id") as HTMLInputElement;
    expect(chat.disabled).toBe(false);
    expect(screen.getByText(/群里的「@机器人 #编号 是什么 \/ 忽略」不会生效/)).toBeTruthy();
    fireEvent.change(chat, { target: { value: "oc_0123456789abcdef" } });
    expect(screen.getByText(/openConversationId 以 cid 开头/)).toBeTruthy();
    fireEvent.change(chat, { target: { value: "cidAbC123+/=_-xyz" } });
    fireEvent.click(screen.getByText("添加投递目标"));
    fireEvent.change(screen.getByLabelText("target 2 platform"), { target: { value: "dingtalk" } });
    expect(screen.getByText(/钉钉只能有一个投递目标/)).toBeTruthy();
    expect(screen.getByText("保存").closest("button")!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getAllByText("删除")[1]);
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => expect(api.saveSecuritySettings).toHaveBeenCalledTimes(1));
    expect(api.saveSecuritySettings.mock.calls[0][0].digest_targets).toEqual([
      { platform: "dingtalk", chat_id: "cidAbC123+/=_-xyz", locale: "zh", accounts: "*" }]);
  });

  it("测试日报：投递目标没保存时按钮给原因", async () => {
    api.getSecuritySettings.mockResolvedValue(settings());
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecuritySettingsView />);
    const btn = (await screen.findByText("发一张测试日报")).closest("button")!;
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.getAttribute("title")).toBe("先保存投递目标");
  });

  it("方式 A（没有后端）→ 明说", async () => {
    api.getSecuritySettings.mockResolvedValue({ ok: false, code: "security_findings_unavailable" });
    api.getSecurityFindings.mockResolvedValue({ ok: false, code: "security_findings_unavailable" });
    render(<SecuritySettingsView />);
    expect(await screen.findByText(/这个部署方式不包含安全日报后端/)).toBeTruthy();
  });
});

describe("忽略清单", () => {
  const ignoredRow = () => row({ key: "z", vulnerabilityId: "CVE-2026-0009", packageName: "zlib",
    ignored: { ruleId: "a00000000001", kind: "vuln", reason: "补丁已排期", expiresAt: "2027-03-01T00:00:00Z",
      createdBy: { platform: "feishu", name: "张三" } } });
  const withIgnored = () => {
    const d = data();
    d.rows = [...d.rows, ignoredRow()];
    d.counts = { ...d.counts!, ignored: 1 };
    return d;
  };

  it("已忽略的默认收起；点「已忽略 1」才显示，行变淡、类别列写「已忽略」", async () => {
    api.getSecurityFindings.mockResolvedValue(withIgnored());
    render(<SecurityFindingsPanel />);
    await screen.findByText("CVE-2026-0001");
    expect(document.querySelector('[data-key="z"]')).toBeNull();
    fireEvent.click(screen.getByText("已忽略 1"));
    const z = document.querySelector('[data-key="z"]') as HTMLElement;
    expect(z).toBeTruthy();
    expect(z.dataset.ignored).toBe("1");
    expect(z.textContent).toContain("已忽略");
    expect(Number(z.style.opacity)).toBeLessThan(1);
    fireEvent.click(z);
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).toContain("已忽略（到 2027-03-01）");
    expect(dlg.textContent).toContain("补丁已排期");
    expect(dlg.textContent).toContain("张三");
    expect(dlg.textContent).not.toContain("忽略这一条");       // 已忽略的不再给「忽略」
  });

  it("没有被忽略的就不出现「已忽略」开关", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecurityFindingsPanel />);
    await screen.findByText("CVE-2026-0001");
    expect(screen.queryByText(/^已忽略 /)).toBeNull();
  });

  it("非管理员的抽屉里没有「忽略」按钮", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecurityFindingsPanel />);
    fireEvent.click(await screen.findByText("CVE-2026-0001"));
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).not.toContain("忽略这一条");
    expect(dlg.textContent).not.toContain("按漏洞编号忽略");
  });

  it("管理员按漏洞编号忽略：先给数量，原因必填，提交后重新加载", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    api.createSecurityIgnore.mockResolvedValue({ ok: true, rule: {}, findings: 1 });
    render(<SecurityFindingsPanel canAdmin />);
    fireEvent.click(await screen.findByText("CVE-2026-0001"));
    const dlg = await screen.findByRole("dialog");
    fireEvent.click(screen.getByText("按漏洞编号忽略（CVE-2026-0001）"));
    expect(dlg.textContent).toContain("你能看到的账号里共 1 条（1 个账号）");
    const submit = screen.getByText("忽略").closest("button")!;
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(submit);
    expect(api.createSecurityIgnore).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("忽略原因"), { target: { value: "补丁已排期" } });
    fireEvent.click(screen.getByText("忽略").closest("button")!);
    await waitFor(() => expect(api.createSecurityIgnore).toHaveBeenCalledWith(
      { kind: "vuln", vulnerabilityId: "CVE-2026-0001", reason: "补丁已排期", days: 90 }));
    await waitFor(() => expect(api.getSecurityFindings).toHaveBeenCalledTimes(2));
  });

  it("GuardDuty 只有「忽略这一条」，不给按编号", async () => {
    api.getSecurityFindings.mockResolvedValue(data());
    render(<SecurityFindingsPanel canAdmin />);
    fireEvent.click(await screen.findByText("IAM/CompromisedCredentials"));
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).toContain("忽略这一条");
    expect(dlg.textContent).not.toContain("按漏洞编号忽略");
  });

  const rule = (p: Partial<SecIgnoreRule>): SecIgnoreRule => ({
    ruleId: "a00000000001", kind: "vuln", status: "active", vulnerabilityId: "CVE-2026-0001", groupKeys: [],
    accounts: "*", levelAt: "CRITICAL", resourcesAt: 2, reason: "补丁已排期", createdAt: "2026-12-01T00:00:00Z",
    expiresAt: "2027-03-01T00:00:00Z", createdBy: { platform: "feishu", userId: "ou_1", name: "张三" },
    confirmedBy: { platform: "feishu", userId: "ou_2", name: "李四" }, revokedBy: null, revokedAt: "",
    ref: "#1201-1", headline: "CVE-2026-0001", ...p,
  });

  it("设置页 ⑦：一行一条、默认只看生效中、7 天内到期标出来；抽屉里看审计并撤销（要确认）", async () => {
    const soon = new Date(Date.now() + 3 * 86400000).toISOString();
    api.getSecuritySettings.mockResolvedValue(settings());
    api.getSecurityFindings.mockResolvedValue(data());
    api.listSecurityIgnores.mockResolvedValue({ ok: true, now: "2026-12-01T00:00:00Z", rules: [
      rule({ hitCount: 1, hitFindings: 3, hits: [{ key: `${MEM}#insp#vuln#CVE-2026-0001`, accountId: MEM,
        accountName: "prod", service: "inspector", level: "CRITICAL", headline: "CVE-2026-0001", regions: ["us-east-1"],
        resourceCount: 3, findingCount: 3 }] }),
      rule({ ruleId: "a00000000002", kind: "finding", vulnerabilityId: "", groupKeys: [`${MEM}#gd#type#x`],
        accounts: [MEM], headline: "Backdoor:EC2/C&CActivity.B", ref: "#1201-2", expiresAt: soon, confirmedBy: null }),
      rule({ ruleId: "a00000000004", kind: "finding", vulnerabilityId: "CVE-2026-0004", headline: "CVE-2026-0004",
        groupKeys: [`${MEM}#insp#vuln#CVE-2026-0004`], accounts: [MEM], broken: "severity_up", expiresAt: soon }),
      rule({ ruleId: "a00000000003", status: "revoked", vulnerabilityId: "CVE-2026-0003", headline: "CVE-2026-0003",
        revokedBy: { platform: "web", userId: "u", name: "admin" }, revokedAt: "2026-12-01T01:00:00Z" }),
    ], audit: [
      { id: "s1", at: "2026-12-01T00:00:00Z", action: "ignore_vuln_confirm", platform: "feishu", chatId: "", userId: "ou_2",
        userName: "李四", ruleIds: ["a00000000001"], refs: [], vulns: ["CVE-2026-0001"], reason: "", expiresAt: "",
        code: "", findings: 3 },
      { id: "s2", at: "2026-12-01T00:00:00Z", action: "explain", platform: "feishu", chatId: "", userId: "ou_3",
        userName: "王五", ruleIds: [], refs: ["#1201-4"], vulns: [], reason: "", expiresAt: "", code: "", findings: null },
    ] });
    api.revokeSecurityIgnore.mockResolvedValue({ ok: true, rule: {} });
    render(<SecuritySettingsView />);
    expect(await screen.findByText("⑦ 忽略清单")).toBeTruthy();
    const r1 = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-rule="a00000000001"]');
      if (!el) throw new Error("rule row not rendered yet");
      return el;
    });
    expect(r1.style.height).toBe("56px");
    expect(r1.textContent).toContain("按漏洞编号");
    expect(r1.textContent).toContain("全部账号");
    expect(r1.textContent).not.toContain("7 天内到期");
    const r2 = document.querySelector('[data-rule="a00000000002"]') as HTMLElement;
    expect(r2.textContent).toContain("7 天内到期");
    expect(r2.textContent).toContain("单条");
    expect(document.querySelector('[data-rule="a00000000003"]')).toBeNull();     // 已撤销的默认不显示
    const r4 = document.querySelector('[data-rule="a00000000004"]') as HTMLElement;
    expect(r4.textContent).toContain("已失效");                // 失效比「快到期」更要紧，一格只放一个
    expect(r4.textContent).not.toContain("7 天内到期");
    // 搜索
    fireEvent.change(screen.getByLabelText("搜索忽略规则"), { target: { value: "backdoor" } });
    expect(document.querySelector('[data-rule="a00000000001"]')).toBeNull();
    fireEvent.change(screen.getByLabelText("搜索忽略规则"), { target: { value: "" } });
    // 抽屉：审计 + 撤销
    fireEvent.click(document.querySelector('[data-rule="a00000000001"]')!);
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).toContain("李四");
    expect(dlg.textContent).toContain("确认按漏洞编号忽略");
    expect(dlg.textContent).not.toContain("王五");                // 别的规则的审计不混进来
    expect(dlg.textContent).toContain("现在盖住的（1 组 · 3 条）");
    expect(dlg.textContent).toContain("prod");
    fireEvent.click(screen.getByText("撤销忽略"));
    expect(api.revokeSecurityIgnore).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认撤销"));
    await waitFor(() => expect(api.revokeSecurityIgnore).toHaveBeenCalledWith("a00000000001"));
    await waitFor(() => expect(api.listSecurityIgnores).toHaveBeenCalledTimes(2));
  });

  it("设置页 ⑦：没有规则时只有一行空状态；切到「已撤销」能看到撤销的", async () => {
    api.getSecuritySettings.mockResolvedValue(settings());
    api.getSecurityFindings.mockResolvedValue(data());
    api.listSecurityIgnores.mockResolvedValue({ ok: true, now: "", audit: [], rules: [
      rule({ ruleId: "a00000000003", status: "revoked" })] });
    render(<SecuritySettingsView />);
    expect(await screen.findByText("没有生效中的忽略规则")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /已撤销/ }));
    expect(document.querySelector('[data-rule="a00000000003"]')).toBeTruthy();
  });
});
