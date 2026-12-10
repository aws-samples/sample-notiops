/**
 * IM worker 认安全日报命令（`@NotiOps #1201-3 是什么` / `忽略 …`）要的两样东西：
 *   1. env `SECURITY_TABLE`（`platforms/common/security_hook.py::enabled()` 只看它）；
 *   2. 一条**只限这张表**的 item 级授权 `SecurityDigestImCommands`（没有 Scan / Delete / BatchWrite）。
 * 不传 `securityTableName`（方式 A）时两样都不加 —— 一键部署里没有安全日报。
 *
 * 另外钉住：日报 Lambda 登记机器人话题要的 `CONVERSATIONS_TABLE` 和只有 PutItem 的授权。
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ImStack } from "../lib/im-stack";
import { NotiOpsBackendStack } from "../lib/notiops-backend-stack";

const ENV = { account: "111122223333", region: "us-east-1" };

function synthIm(securityTableName?: string): Record<string, any> {
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "im-security-"));
  try {
    const app = new cdk.App({ outdir, context: { enabledPlatforms: "feishu,slack,dingtalk" } });
    const im = new ImStack(app, "TestIm", {
      env: ENV, metricsTableName: "m", configTableName: "c", conversationsTableName: "v", skillsBucketName: "s",
      enabledPlatforms: ["feishu", "slack", "dingtalk"], securityTableName,
    });
    return Template.fromStack(im).toJSON();
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}

function statements(tpl: Record<string, any>): any[] {
  return Object.values(tpl.Resources as Record<string, any>)
    .filter((r) => r.Type === "AWS::IAM::Policy")
    .flatMap((r) => r.Properties.PolicyDocument.Statement as any[]);
}

function workers(tpl: Record<string, any>): any[] {
  return Object.values(tpl.Resources as Record<string, any>)
    .filter((r) => r.Type === "AWS::Lambda::Function" && /worker/.test(String(r.Properties.FunctionName || "")));
}

describe("IM 安全日报命令的 env 和授权", () => {
  test("给了表名：三个 worker 都有 SECURITY_TABLE，授权只到这张表的 item 级", () => {
    const tpl = synthIm("notiops-security");
    const ws = workers(tpl);
    expect(ws.length).toBe(3);
    for (const w of ws) expect(w.Properties.Environment.Variables.SECURITY_TABLE).toBe("notiops-security");
    const sec = statements(tpl).filter((s) => s.Sid === "SecurityDigestImCommands");
    expect(sec.length).toBe(1);
    expect([...sec[0].Action].sort()).toEqual([
      "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem", "dynamodb:GetItem",
      "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem",
    ]);
    const res = JSON.stringify(sec[0].Resource);
    expect(res).toContain(":table/notiops-security");
    expect(res).not.toContain("/index/");
    expect(res).not.toContain("*");
  });

  test("没给（方式 A 的形状）：不加 env、不加授权", () => {
    const tpl = synthIm(undefined);
    for (const w of workers(tpl)) expect(w.Properties.Environment.Variables.SECURITY_TABLE).toBeUndefined();
    expect(statements(tpl).filter((s) => s.Sid === "SecurityDigestImCommands")).toEqual([]);
  });

  test("日报 Lambda：有 CONVERSATIONS_TABLE，会话表只给 PutItem", () => {
    const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "im-security-backend-"));
    try {
      const app = new cdk.App({ outdir });
      const backend = new NotiOpsBackendStack(app, "TestBackend", { env: ENV });
      const tpl = Template.fromStack(backend).toJSON();
      const fns = Object.entries(tpl.Resources as Record<string, any>)
        .filter(([, r]) => r.Type === "AWS::Lambda::Function" && r.Properties.FunctionName === "notiops-security-digest");
      expect(fns.length).toBe(1);
      expect(fns[0][1].Properties.Environment.Variables.CONVERSATIONS_TABLE).toBeDefined();
      const roleRef = JSON.stringify(fns[0][1].Properties.Role);
      const roleId = Object.entries(tpl.Resources as Record<string, any>)
        .find(([id, r]) => r.Type === "AWS::IAM::Role" && roleRef.includes(id))?.[0];
      expect(roleId).toBeDefined();
      const conv = Object.entries(tpl.Resources as Record<string, any>)
        .find(([, r]) => r.Type === "AWS::DynamoDB::Table" && r.Properties.TableName === "notiops-conversations")?.[0];
      const policies = Object.values(tpl.Resources as Record<string, any>)
        .filter((r) => r.Type === "AWS::IAM::Policy" && JSON.stringify(r.Properties.Roles).includes(roleId!));
      const onConv = policies.flatMap((p) => p.Properties.PolicyDocument.Statement as any[])
        .filter((s) => JSON.stringify(s.Resource).includes(conv!));
      expect(onConv.length).toBe(1);
      expect(onConv[0].Action).toBe("dynamodb:PutItem");
      // 定时发送的 tick 钉在每小时 0/15/30/45 分：rate(15 minutes) 的相位随规则创建时刻漂，08:30 会拖到 08:39
      const tick = Object.values(tpl.Resources as Record<string, any>)
        .filter((r) => r.Type === "AWS::Events::Rule" && r.Properties.Name === "notiops-security-digest-tick");
      expect(tick.length).toBe(1);
      expect(tick[0].Properties.ScheduleExpression).toBe("cron(0/15 * * * ? *)");
    } finally {
      fs.rmSync(outdir, { recursive: true, force: true });
    }
  });
});
