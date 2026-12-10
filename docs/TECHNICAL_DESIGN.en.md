# NotiOps — Technical Design

> 🌐 **Language**: [中文](TECHNICAL_DESIGN.md) · [English](TECHNICAL_DESIGN.en.md)
>
> **One-liner**: a **read-only, traceable agentic AI assistant for your cloud**, with **Web Chat** as the primary surface — talk to the AWS ops agent (Strands / Bedrock **AgentCore Runtime**) right in the browser to run investigations / FinOps / cases / Skills, read-only on the customer's infrastructure and never mutating the environment (the only write: AWS Support cases the user confirms); as a necessary supplement, it also brings **AWS DevOps Agent** (the agentic investigation service exposed by the `aidevops` API) into enterprise IM (Feishu / Slack / DingTalk), so users can `@bot 一句话` in alert channels to launch investigations, watch real-time progress, and receive localized reports — **without ever logging into the AWS console**.

**Version**: v1.3 · 2026-06-10

> Companion docs:
> - [DEPLOYMENT.en.md](DEPLOYMENT.en.md) — full deployment guide (one-command from registering IM apps to first smoke test)
> - [USER_GUIDE.en.md](USER_GUIDE.en.md) — end-user guide (sample dialogues, card semantics, FAQs)

---

## Table of Contents

1. [Project Background and Positioning](#1-project-background-and-positioning)
2. [Overall Architecture](#2-overall-architecture)
   - 2.4 [Web Chat architecture (agentic AI assistant)](#24-web-chat-architecture-agentic-ai-assistant)
3. [Core Data Flow](#3-core-data-flow)
4. [Module Deep-Dives](#4-module-deep-dives)
   - 4.1 [Intent classifier `bedrock_intent`](#41-intent-classifier-bedrock_intent)
   - 4.2 [General chat + three-layer defense `bedrock_chat`](#42-general-chat--three-layer-defense-bedrock_chat)
   - 4.3 [Webhook dispatch `webhook_dispatch`](#43-webhook-dispatch-webhook_dispatch)
   - 4.4 [Live progress card `progress_poller` + `progress_card` (⚠️ retired, rollback path)](#44-live-progress-card-progress_poller--progress_card)
   - 4.5 [Next-step suggestions `next_steps`](#45-next-step-suggestions-next_steps)
   - 4.6 [Push mode `push_event` + `push_handler`](#46-push-mode-push_event--push_handler)
   - 4.7 [Case management `case_management`](#47-case-management-case_management)
   - 4.8 [Cross-link state `ddb_state`](#48-cross-link-state-ddb_state)
   - 4.9 [Bilingual support `i18n` + `locale_resolver`](#49-bilingual-support-i18n--locale_resolver)
   - 4.10 [AWS docs retrieval MCP integration](#410-aws-docs-retrieval-mcp-integration)
5. [Security Design](#5-security-design)
6. [Deployment](#6-deployment) — full deploy guide lives in [DEPLOYMENT.en.md](DEPLOYMENT.en.md)
7. [Observability](#7-observability)
8. [Extending to New Platforms](#8-extending-to-new-platforms)
9. [Roadmap](#9-roadmap)
10. [Appendix](#10-appendix)
    - 10.1 [File layout](#101-file-layout)
    - 10.2 [DDB table schema](#102-ddb-table-schema)
    - 10.3 [Full configuration parameter list](#103-full-configuration-parameter-list)
    - 10.4 [Test coverage](#104-test-coverage)
    - 10.5 [Common ops commands](#105-common-ops-commands)

---

## 1. Project Background and Positioning

### 1.1 What is AWS DevOps Agent

**AWS DevOps Agent** is AWS's agentic cloud-resource investigation service, exposed via the `aidevops` API:

- **Read-only permission model**: the Agent reads AWS resources using a role the customer grants to the Agent service to perform investigations; it does not mutate the environment (this bot does not deal with that permission layer — see §5.1)
- **Agentic loop**: comes with a built-in plan → tool-call → reflect loop, producing a structured investigation report plus journal trace
- **Full lifecycle EventBridge events**: `Investigation Started` / `In Progress` / `Completed`, etc.
- **Boundary between this bot and the Agent**: the IM worker calls the DevOps Agent control-plane API with its own execution role — `CreateBacklogTask` / `GetBacklogTask` to start and track investigations, `ListJournalRecords` to read progress, `CreateChat` / `SendMessage` for direct Q&A (full permission list in §5.1); the customer's resources are read on the Agent service side, with the role the customer grants to the Agent, which is fully isolated from the bot's IAM

### 1.2 The pain points it addresses vs. the status quo

| Pain point | Status quo |
|---|---|
| **Cumbersome entry point** | Must log in to the AWS console → find the DevOps Agent entry → create a task → wait for the result |
| **Fragmented alert response** | Alerts arrive in Feishu / Slack, but responding requires switching to a browser, breaking flow |
| **Mobile is barely usable** | The console's mobile experience is poor |
| **Inefficient collaboration** | Investigation results are shared via screenshots; reuse across the team is hard |
| **Heavy permission management** | Every user needs AWS console access |

### 1.3 Project intent

The goal of NotiOps: **let SREs stay in control of their cloud environment anytime, anywhere**. The primary surface is a **read-only Web Chat console** — open a browser and talk to the AWS ops agent to run investigations / FinOps / cases / Skills, with no AWS console login and no permission-approval wait; as a necessary supplement, it also connects AWS DevOps Agent into the IM tools customers already live in (Feishu / Slack / DingTalk) so alert response can happen right in the channel by `@bot`. **Lowering the usage barrier is the core goal.**

The core idea is "**deliver the capability where the user already is**": the primary form is an open-and-go Web Chat console, and the bot also appears in the IM workflow customers use every day, so that "starting an investigation / checking an alarm / handling a case" feels as natural as everyday chat.

### 1.4 Project core argument

> DevOps Agent is a great tool, but **reaching the customer** is currently the biggest bottleneck.
>
> This project solves that "last mile" with engineering rigor: the primary Web Chat console lets any team member run read-only investigations straight from a browser, with no AWS console access required; and on the IM side, as a supplement, once deployed the bot lives in the team's existing Feishu / Slack / DingTalk channels, ready to be @-ed for ad-hoc investigations at any time. Alert-type events (AWS Health / CloudWatch Alarm / GuardDuty and others; 5 sources on by default) land in the Web "Notifications" inbox, where one click on "Investigate" on the card starts an investigation; the IM-side Push-mode rules ("investigate as soon as an event arrives and post the result back to the channel") exist but are off by default, and the push chain is not wired up in the current release (see §4.6).

### 1.5 Design principles

1. **Don't touch the DevOps Agent backend protocol**: all enhancements live on the IM-adapter and front-end Lambda side
2. **Platform-agnostic**: shared `core/` code + per-platform `platforms/<name>/` adapter; adding a new IM platform should not touch `core/`
3. **Zero-change promise**: the entire bot path is read-only on the customer's infrastructure and never mutates the customer's cloud environment (the only write: AWS Support cases the user confirms; see §5)
4. **Always degrade on failure**: Bedrock errors / mode disabled / parsing failures all fall back to the read-only investigate path; never silently drop a message
5. **Least privilege**: the IM Lambda execution role is granted action by action from an allowlist (see §5.1) and has no write access to the customer's infrastructure (EC2 / RDS / IAM, ...)

---

## 2. Overall Architecture

### 2.1 AWS service deployment diagram

The architecture is presented as four views (Executive overview / logical account view /
cross-account topology / request sequence). Each view's purpose, audience, and key
annotations are described in [architecture-diagram.md](architecture-diagram.md);
for the AWS-resource-inventory view see [architecture.md](architecture.md).

### 2.2 High-level component diagram

```
┌────────────────────────────────────────────────────────────────────┐
│                       Customer IM platforms                        │
│  ┌─────────┐  ┌─────────┐  ┌──────────┐  ┌─────────┐              │
│  │ Feishu  │  │  Slack  │  │ DingTalk │  │  Teams  │←Teams future │
│  └────┬────┘  └────┬────┘  └────┬────┘  └─────────┘              │
└───────┼────────────┼────────────┼──────────────────────────────────┘
        │  webhook   │ webhook    │ webhook (HTTP Mode, not Stream)
        │  (HTTPS)   │ (Events / Interactivity / Slash)
        ▼            ▼            ▼
┌────────────────────────────────────────────────────────────────────┐
│                    NotiOps (this project)                 │
│                                                                    │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐         │
│  │  Feishu      │    │  Slack       │    │  DingTalk    │         │
│  │  ingress λ   │    │  ingress λ   │    │  ingress λ   │         │
│  │  + worker λ  │    │  + worker λ  │    │  + worker λ  │         │
│  │  (ImStack)   │    │  (ImStack)   │    │  (ImStack)   │         │
│  └──────┬───────┘    └──────┬───────┘    └──────┬───────┘         │
│   ingress: fronted by an API GW HTTP API; verify + async invoke     │
│   (the old ECS Fargate long connection was retired on 2026-09-03 /  │
│    M2; only the source stays as a rollback path)                    │
│         │                   │                   │                   │
│         └───────────────────┼───────────────────┘                   │
│                             ▼                                       │
│  ┌─────────────────────────────────────────────────────┐           │
│  │           core/  platform-agnostic shared code       │           │
│  │  • bedrock_intent   (intent classification)          │           │
│  │  • bedrock_chat  (general chat + 3-layer, rollback)  │           │
│  │  • nl_router        (0-token bilingual intent route) │           │
│  │  • devops_agent     (dispatch + progress polling)    │           │
│  │  • next_steps       (post-report suggestion gen)     │           │
│  │  • case_management  (Support case management)        │           │
│  │  • push_event       (alert event normalization)      │           │
│  │  • webhook_dispatch (HMAC-signed dispatch)           │           │
│  │  • ddb_state        (DynamoDB state management)      │           │
│  └─────────────────────────────────────────────────────┘           │
│                   │                                                 │
│                   ▼                                                 │
│  ┌──────────────────────────────────────────────────┐              │
│  │          AWS Lambda (serverless)                 │              │
│  │  • report-handler  (Investigation Completed)     │              │
│  │  • push-handler    (CloudWatch / Backup / ...)   │              │
│  └──────┬───────────────────────────────────┬───────┘              │
└─────────┼───────────────────────────────────┼──────────────────────┘
          │ aidevops:ListJournalRecords      │ EventBridge × 5 rules
          ▼                                   ▼
   ┌──────────────────────┐          ┌─────────────────────┐
   │  AWS DevOps Agent    │          │  AWS service event  │
   │  (backend            │          │  sources:           │
   │   investigation      │          │  CloudWatch /       │
   │   engine)            │          │  Health / Backup /  │
   │                      │          │  GuardDuty / ...    │
   └──────────────────────┘          └─────────────────────┘
```

### 2.2 Three-layer responsibility split

| Layer | Physical location | Responsibility | Code |
|---|---|---|---|
| **L1 platform adapter** | Lambda (one pair per platform: ingress + worker, in `ImStack`) | ingress: signature check + immediate ACK + async hand-off; worker: idempotent de-dup + message / card-callback routing and handling | `platforms/{feishu,slack,dingtalk}/lambda_ingress.py` + `lambda_worker.py` (the rollback-only long-connection entrypoints live in `platforms/*/app/`) |
| **L2 shared business logic** | Same process as L1 or inside Lambda | Deterministic intent routing (`core/nl_router`, 0 tokens), chat, progress polling, case, push, signed dispatch | `core/` |
| **L3 background jobs** | AWS Lambda (stateless) | Receive EventBridge events, render reports, deliver to IM | `shared/report_delivery/report_handler.py`, `shared/report_delivery/push_handler.py`, `shared/report_delivery/feishu_sender.py`, `shared/report_delivery/slack_sender.py` |

L2 is shared by two kinds of callers — the IM worker / background Lambdas (`core/` + `shared/` are included in the deployment package at packaging time by CDK); before M2 there were also the ECS tasks on the rollback path (in-process import), and that path is now retired.

### 2.3 Deployment topology

```
                    ┌─────────────────────────────────┐
                    │       AWS Account               │
                    │                                 │
Feishu ─ webhook →  │  ┌──────────────┐              │
                    │  │ API GW HTTP  │  Feishu      │
                    │  │ API + ingress│  (sizes      │
                    │  │ λ + worker λ │   below)     │
                    │  └──────┬───────┘              │
                    │         │                      │
                    │  ┌──────▼───────┐              │
 Slack ─ webhook →  │  │ API GW HTTP  │  Slack       │
                    │  │ API + ingress│  (same)      │
                    │  │ λ + worker λ │              │
                    │  └──────┬───────┘              │
                    │         │                      │
                    │  ┌──────▼───────┐              │
DingTalk ─ webhook →│  │ API GW HTTP  │  DingTalk    │
                    │  │ API + ingress│  (same)      │
                    │  │ λ + worker λ │              │
                    │  └──────┬───────┘              │
                    │         │                      │
                    │   ┌─────▼────────────────────┐ │
                    │   │  Shared backend          │ │
                    │   │  • DynamoDB (cross-plat) │ │
                    │   │  • S3 (reports + traces) │ │
                    │   │  • Secrets Manager       │ │
                    │   │  • Bedrock (Converse)    │ │
                    │   │  • Lambda × 2            │ │
                    │   │  • EventBridge × 5 rules │ │
                    │   └──────────────────────────┘ │
                    └─────────────────────────────────┘
```

**Key design:** each IM platform gets its own HTTP API + its own ingress/worker Lambda (all inside the same `ImStack`; every IM Lambda shares one execution role), and **all platforms share the same `core/` code + shared DDB / Lambda / S3 + the same progress-polling Lambda** (the progress poller serves Feishu / Slack only: DingTalk cannot edit a sent message, so its worker appends progress messages instead). Customers can deploy just one platform or pick several.

**Function sizes** (the same for all three platforms, defined in `infra/lib/constructs/im-core.ts`): ingress 2048 MB / 20 s with `reservedConcurrentExecutions=10`; worker 1024 MB / 900 s. The ingress memory and timeout are set by **cold start** (the verify + async hand-off itself takes tens of milliseconds); going lower runs into the 10-second limit of the Lambda INIT phase — the measurements are in the comment on the Feishu ingress there.

> ⚠️ Before 2026-09-03 (M2) this was one ECS Fargate Service per platform (512 CPU / 1024 MB, long connection / Socket Mode) deployed by `BotStack` — now retired; `infra/lib/bot-stack.ts` is kept only as a source-level rollback path.

---

### 2.4 Web Chat architecture (agentic AI assistant)

> **Positioning**: Web Chat is NotiOps's **primary surface** — a browser-based agentic assistant you talk to the AWS ops agent from, with the IM surfaces (Feishu / Slack / DingTalk) as a necessary supplement for alert-channel response. It has its own agent runtime, BFF, frontend, and auth chain, and shares some backend constraints and storage with the IM side (e.g. the `reports/` prefix of the shared data bucket, the model catalogue, the read-only defense philosophy; Skills are Web-only — IM's skill entry was retired on 2026-09-06), but it **does not reuse the IM side's `core/` / IM worker Lambda / EventBridge dispatch chain**.

#### 2.4.1 Four-layer components

```
┌───────────────────────────────────────────────────────────────┐
│  Browser · React / Vite frontend                              │
│  • Left nav: Notifications / Investigate / Cost / Cases /      │
│    + More (Inspection / Skills / Admin)                        │
│    (Security is folded into Investigate; the Investigate /     │
│     Cost / Cases dashboards hang above the composer)           │
│  • Main chat + right "Sources / Thinking" dock                 │
│  • Model switch · account selector · web-search toggle · /menu │
└───────────────┬───────────────────────────────────────────────┘
                │ Cognito login → Identity Pool temp credentials
                │ SigV4-signed requests to the Function URL
                ▼
┌───────────────────────────────────────────────────────────────┐
│  BFF · Node.js 24 Lambda (Function URL, streaming SSE)        │
│  • Auth: Function URL AUTH_TYPE = AWS_IAM (SigV4 verification) │
│  • Forwards chat to AgentCore Runtime, turns output into SSE   │
│  • Deterministic endpoints: /actions/execute (case creation),  │
│    /support/services (real service catalog), inbox reads       │
└───────────────┬───────────────────────────────────────────────┘
                │ invokes Bedrock AgentCore Runtime
                ▼
┌───────────────────────────────────────────────────────────────┐
│  Agent · Bedrock AgentCore Runtime (Strands agent)            │
│  • single agent + toolset + per-theme focus layer             │
│  • investigate_live (DevOps Agent deep investigation, streaming│
│    async-gen)                                                  │
│  • create_case_from_template (deterministic case creation      │
│    against the real catalog)                                   │
│  • strictly read-only (defense in depth, see 5.3)             │
└───────────────────────────────────────────────────────────────┘

Side path: EventBridge sources → notiops-web-notif-handler (Lambda)
      → writes the notif# segment of the DynamoDB single table
        notiops-web-chat (persistent inbox)
```

#### 2.4.2 Components and responsibilities

| Layer | Physical location | Responsibility |
|---|---|---|
| **Frontend** | React / Vite (static hosting) | theme nav, chat UI, right dock, model / account / web-search toggles; `config.json` injects `chatApiBase` + cognito + `identityPoolId` |
| **BFF** | Node.js 24 Lambda + Function URL (`notiops-web-chat-bff`) | Function URL response-streams SSE; forwards chat to AgentCore Runtime; exposes deterministic endpoints (case execution `/actions/execute`, service catalog `/support/services`, inbox reads) |
| **Agent** | Bedrock AgentCore Runtime (Strands agent) | single agent + tools + per-theme focus layer; `investigate_live` streaming investigation; `create_case_from_template` deterministic case creation; strictly read-only |
| **Notification handler** | Lambda (`notiops-web-notif-handler`) | consumes EventBridge sources, reuses the `core/push_event` normalizer + dedup (same event 5 min, Trusted Advisor 24 h; redeliveries of one event 24 h), writes the DDB `notif#` segment (persistent inbox) |
| **Storage / infra** | CDK `WebChatStack` | DynamoDB single table `notiops-web-chat`; BFF Lambda + Function URL (`AWS_IAM`) |

#### 2.4.3 Auth chain (Cognito + SigV4)

```
Browser
  │ 1. Cognito login (reuses the notiops user pool)
  ▼
Cognito User Pool  ──►  Identity Pool
  │ 2. exchange the ID token for Identity Pool temporary AWS credentials
  ▼
Browser holds temporary credentials
  │ 3. SigV4-sign requests to the BFF Function URL
  ▼
BFF Function URL (AUTH_TYPE = AWS_IAM) verifies and admits
```

- **User pool is reused** from the notiops side; no new identity system
- **Function URL uses `AWS_IAM`**, relying on SigV4 to block unauthorized requests rather than building a bespoke token check
- The frontend `config.json` injects `chatApiBase` (BFF Function URL) + cognito config + `identityPoolId`
- **Two-step verification (authenticator app, TOTP; from v1.0.34)**: the user pool has three modes, `OFF` / `OPTIONAL` (default) / `REQUIRED`, configured in one place per deployment path (the one-click parameter `MfaMode`; `MFA_MODE` → `-c mfaMode=` for `setup.sh`) and landing on the same `MfaConfiguration` / `EnabledMfas` (checked by `infra/test/web-mfa.test.ts`). Setting up and entering codes happen in the browser, through Amplify straight to Cognito; the BFF never sees the key or the codes. The BFF does two things: the Admin pages (all of `/admin/*`, covered by `nav:admin`) require the caller to have set it up, judged by the user's current state in Cognito (`AdminGetUser`) because the ID token carries no "this sign-in used MFA" claim; and an admin can reset it for someone who lost their phone (`AdminDeleteSoftwareToken` deletes their registered authenticator, plus a global sign-out; turning the preference off is not enough, because with `REQUIRED` the authenticator stays registered and Cognito keeps asking for its codes). Setting it up at sign-in (Cognito's `MFA_SETUP`) only registers the authenticator without turning it on, which `AdminGetUser` does not show, so the sign-in page turns it on and makes it preferred (`updateMFAPreference`) once it has the tokens; otherwise an admin in `REQUIRED` mode would have to set it up again to open the Admin pages. The BFF reads the mode from the user pool (`GetUserPoolMfaConfig`), not from an environment variable, so the two cannot drift. See `bff/web-chat/mfa.mjs`
- **Forgotten passwords (from 2026-10-30)**: self-service recovery (`Forgot password?` on the sign-in page → Cognito `ForgotPassword` / `ConfirmForgotPassword`, codes only to a **verified** email), changing the password and adding / changing the email all run in the browser through Amplify straight to Cognito — the BFF is not involved and there is no unauthenticated server entry point; the sign-in page never shows the delivery address (the user pool has `PreventUserExistenceErrors` on, so Cognito answers with a random simulated result for an account that does not exist; for an existing account without a verified email it actually returns `InvalidParameterException`, and the page then says to ask an admin). The BFF only gains two admin routes (`bff/web-chat/passwords.mjs`, under `nav:admin` and its two-step verification gate): a reset is `AdminSetUserPassword(Permanent=false)` with a one-time temporary password plus `AdminUserGlobalSignOut` (deliberately not `AdminResetUserPassword`: it relies on an emailed code and simply fails for anyone without a verified email — exactly the people who need an admin); setting an email is `AdminUpdateUserAttributes(email, email_verified=true)`, after a `ListUsers` check for the same email — Cognito does not stop it and would move another user's sign-in alias over (seen on a scratch user pool). New users need an email address, checked the same way (for someone else's email Cognito returns the same `UsernameExistsException` as for a taken username). Three in-place user-pool settings are shared by both deployment paths (`infra/lib/constructs/web-password.ts`: recovery through a verified email only, the verification email text, keep the old email until a new one is verified), and the pool's logical ID is pinned so it is never replaced (`infra/test/web-password.test.ts`).
- **Skills that need NotiOps tools DevOps Agent cannot substitute (from 2026-11-02)**: `bff/web-chat/skill_tools.mjs` checks whether a Skill (canonical body plus every localized body) uses a tool that exists only in NotiOps's own agent and has no substitute in DevOps Agent — currently `aws_whats_new`, `aws_whats_new_report` (What's New is not an AWS API) and `web_search`. The agent's other tools are not flagged, because DevOps Agent has its own way to do them (use_aws, the installed copy of a Skill's reference files, its own documentation search), and flagging them would break Skills written for DevOps Agent. When a Skill uses one: the publish dialog warns; scheduled tasks refuse it (400 `skill_needs_notiops_tools` with the tool names), the editor does not let you pick it, and at run time no investigation is started and the task pauses on the first run; direct deep investigations and DevOps conversations do not send that turn and point to a "NotiOps" conversation instead. Both lists are checked against the agent source: every `@tool` in `main.py` (including async def) must fall into exactly one of them (`tests/skill_tools.test.mjs`). Origin: a scheduled task ran the preset whats-new-report; DevOps Agent read the Skill but had neither tool.
- **Scheduled tasks (More → Scheduled tasks, from v1.0.35; modelled on Claude Code's scheduled tasks)**: run a deep investigation with a Skill **published to DevOps Agent** on a schedule. Scheduling is **one fixed EventBridge rule (every 5 minutes) that triggers the BFF, plus task rows in DynamoDB** (`routine#…` in `notiops-web-chat`), not one EventBridge Scheduler schedule per task: CloudFormation owns the rule, nothing is created at runtime, the BFF needs neither `scheduler:*` nor `iam:PassRole`, and both deployment paths get it from the shared `web-chat-core.ts` (the same trade-off as inspection's `lambda_inspection_scheduler`); the cost is a 0–5 minute start delay. The tick is routed before authentication on a fixed `source` and holds a lease (one tick at a time). The description **does not include the Skill body**, only the trigger marker `NOTIOPS_SKILL:<id>` and a reference to the installed copy (DevOps Agent picks Skills by matching the description and has no "use this Skill" parameter; `CreateBacklogTask.description` is limited to 10,000 characters); afterwards the journal's `utilization` record shows whether it was really loaded. Completion is detected by polling `GetBacklogTask` in the tick, not by the callback Lambda (web-only one-click deployments don't have it). Guardrails: at most hourly, at most 2 at once (an Agent Space runs 3 investigations at a time by default, leaving one for interactive use), overlapping runs skipped, only the latest missed run caught up (within 6 hours), auto-pause after 3 failures in a row, the `appconfig#routines/enabled` kill switch, and a `clientToken` that makes each scheduled occurrence idempotent. Results become a chat for the owner, an account-wide notification and a run record; reports go under `routine-reports/` (30 days, outside the 7-day `reports/` rule). See `bff/web-chat/routines_run.mjs`, `routines_schedule.mjs` and `routines_api.mjs`

#### 2.4.4 SSE event types (BFF → frontend)

The BFF turns AgentCore Runtime output into a single SSE event stream; the frontend renders by type:

| Event type | Meaning | Frontend target |
|---|---|---|
| `token` | incremental text token | appended char-by-char to the main chat bubble |
| `sources` | tool calls / cited sources | right-side Sources panel |
| `actions` | structured actions (e.g. case preview card) | inline card in the main chat |
| `followups` | follow-up / suggested next queries | suggestions at the bottom of the main chat |
| `investigation_step` | a DevOps Agent investigation step (Observation / Finding) | right-side "Thinking" panel (the only process panel; it docks where Sources docks, and opening it closes Sources; it opens by itself on the turn's first step unless the user has closed it by hand before; each reply has at most one "View thinking · N steps" entry, above the body — it appears only when the reply has process steps, and only until the page is reloaded, because steps are not persisted) |
| `thinking_step` | one reasoning / processing step (tool call with an input summary, tool-result summary) | same "Thinking" panel |
| `reasoning` | incremental model reasoning | same "Thinking" panel, and **only** there (no collapsed grey copy inside the bubble) |
| `usage` | token usage | session stats / debugging |
| `done` | round finished | closes the stream, unlocks input (supports stop-generation) |

#### 2.4.5 Left-side theme navigation (ordered)

Top level is Notifications / Investigate / Cost (FinOps) / Cases, plus an expandable "More" holding Inspection / Skills / Admin (moved there on 2026-10-10 at the user's request; on 2026-09-11 "Admin" had been promoted out of "More" — this reverses that). "More" expands by itself when the current page belongs to it, remembers its open state in localStorage (`notiops.moreOpen`), and is not rendered when none of the three is permitted; "Customize" stays off via `SHOW_CUSTOMIZE_ITEM = false`. ⚠️ "How many sidebar items" ≠ "how many chat topics": of these seven, "Inspection" is a **dashboard-only entry** and "Admin" is a console, so `TOPICS` holds only **4** (investigate / finops / cases / whats-new). ⚠️ **There is no "Security" item** — it was removed the same day (see below); the security dashboards are reachable only from the "Security posture" pill above the Investigate composer, and `Sidebar.tsx` no longer even declares the `showSecurity` / `securityActive` / `onSecurity` props. Adding the entry back would resurrect a retired chat topic in the navigation.

> **2026-09-11: "Security" is no longer a chat topic — only its dashboards remain.** Its chat capability was already a strict subset of Investigate's (the agent's `_TOPIC_FOCUS` has no `security` entry, and it mounted only the 8 core tools versus Investigate's 22), so the same security question got a worse answer there. What changed:
> - **`security` removed from the topic registry**, and its 6 starter questions folded into Investigate's pool as a set (6 → 12);
> - **the sidebar item is gone entirely** (the same day's second pass: it was first changed to open the dashboards directly, then removed outright, because leaving a same-named top-level entry makes it look like Security is still an independent chat topic); the security dashboards are reachable only from the pill row below;
> - Investigate gained a **coarse-grained** pill row **above the composer** (`Operations overview` / `Security posture`) — deliberately only two pills, so adding panels to either tree never adds a pill here; the row is a single `nowrap` line with horizontal scroll, and **`flex-wrap` is not allowed** (wrapping would push the composer down). The row is **left-aligned with the chat box** (`.dashpills` and `.cbox` are both children of `.cwrap`, so the default `flex-start` already lands on the box's left edge — **no selector may give it a `justify-content`**, not even in the empty state), and it carries **no** leading "Dashboards" icon/label;
> - Cost and Cases **use the same pill row** (`Spend & savings` / `Case progress`), replacing the old "Open Dashboard" tab that used to sit flush against the composer's top-left corner — `Composer`'s `onOpenDashboard` prop and the `.cbox-tabs` / `.cbox-tab` / `.cbox.has-tab` CSS rules were all deleted along with it;
> - **The four pill names deliberately do not share a common suffix**, and the icons carry **no colour**. The first cut named all four "XX posture"; the customer pointed out that three of them were forced — `posture` is an industry term in security (CSPM = Cloud Security **Posture** Management), so only "Security posture" stands up, while `Case posture` is barely idiomatic English. The second cut names each pill after its own tree's semantic core: `Operations overview` (6 of the 7 panels are alarms / health / EOL risk), `Spend & savings` (of 11 panels, half are "what did we spend" and half "how do we save"), `Case progress` (all 4 are "where is this now, whose move is it") — each language just has to read well on its own; matching word shapes is not a goal. One collision is known and deliberately accepted: "Operations overview" sits close to that tree's own first panel, "Alarm overview" (the customer picked it over the alternative). The colour change deleted `.dashpill svg:first-of-type { color: var(--orange) }` — `icons.tsx` hardcodes no colour at all (everything is `currentColor`) and the dashboard browser's left rail was already `--muted` / `--text` when selected, so that one rule was the **only** place that could tint a pill icon; removing it makes the whole chain colourless. Visual hierarchy now comes from `.dashpill svg:last-of-type { opacity:.5 }` instead of hue. Both facts are pinned by source-level assertions in `topicmerge.test.tsx`;
> - existing `topic:"security"` conversation rows **cannot be changed** (`ensureConversation` writes under `attribute_not_exists(SK)` and no endpoint can mutate `topic`), so normalisation happens on **read**: the frontend's `normalizeTopic` (when hydrating the conversation header) plus the BFF's `topic.mjs` on **both** `POST /stream` and `POST /warmup` — the agent's LRU cache key includes `topic`, so normalising only one of them would waste every warmup. The BFF **passes unknown topics through unchanged and applies no allowlist**, to avoid breaking older clients.

New conversations default to **Kimi K3** (`global.moonshotai.kimi-k3`; IM chat via `/agent notiops` uses the same default — both surfaces share one catalogue and one default; IM's internal helper calls such as case analysis / classification read the separate SSM `/notiops/agent/model_id` slot instead, see §4.7.5); out of the box the other options are Grok 4.7, GLM 5.3, Claude Sonnet 5.5, Claude Opus 5.5, DeepSeek V3.2, GPT-5.6 Terra, and GPT-6 Sol. Both the default and the enabled set are set by an administrator on the Admin "Models" page (source of truth: `config/llm-model-catalog.json` → DynamoDB `llmcfg`; each model's `surfaces` decides whether it shows up on Web, IM, or both — DeepSeek V3.2 is Web-only, for example). Model preference is remembered per conversation, and each reply is attributed with the model used. The account selector defaults to the deployment account (team-shared); the web-search toggle defaults to off.

> ⚠️ **There is no "FinOps Agent" toggle in the Cost (FinOps) theme**: the permanently greyed-out "coming soon" placeholder was removed from the UI on 2026-09-13 (it comes back when the feature actually ships). The toolbar's "Deep Dive" (DevOps Agent) shows in the Investigate and Cost themes (`types.ts::topicHasDevopsAgent` excludes general / cases / What's New) and **defaults to off in every theme**; "DevOps Chat" is offered only in Investigate.

---

## 3. Core Data Flow

### 3.1 End-to-end timeline of one full investigation

```mermaid
sequenceDiagram
    participant U as User (Feishu)
    participant GW as API GW HTTP API
    participant IN as ingress λ
    participant W as worker λ
    participant Agent as AWS DevOps Agent
    participant P as notiops-im-progress λ
    participant L as Lambda<br/>(report-handler)
    participant S3 as S3
    participant DDB as DynamoDB

    U->>GW: @bot deep dive on i-0123 CPU
    GW->>IN: $default catch-all (unauthenticated; verification happens on the body)
    IN->>IN: lark_oapi decrypt + signature check
    IN->>W: async invoke (InvocationType=Event)
    IN->>U: 👀 reaction (**must come after the invoke**)
    IN-->>GW: 200 (instant ACK — Feishu has a ~3s hard timeout)

    W->>DDB: put_new_event (event_id idempotent dedup)
    W->>W: nl_router.route(text) → investigate<br/>(regex, **0 tokens**) + strong-change gate passes
    W->>Agent: CreateBacklogTask(title, description)
    Agent-->>W: task_id + execution_id
    W->>U: "dispatched" card → message_id
    W->>DDB: put imtask# (execution_id / task_id / message_id / seen_ids)
    W->>DDB: link_incident (incident#xxx / task#xxx → chat_id)

    Note over P,DDB: EventBridge rate(1 minute) → scan imtask#

    P->>Agent: ListJournalRecords + GetBacklogTask
    Agent-->>P: new journal records + status
    P->>P: compute new_lines from the seen_ids cursor (**0 tokens**)
    P->>U: update_card on the same card (append progress lines)

    Note over Agent: investigation completes → P writes the "done" card and deletes the imtask# row

    Agent->>L: EventBridge "Investigation Completed"
    L->>Agent: ListJournalRecords (pull full journal)
    L->>L: render trace.html + extract summary_md
    L->>S3: upload + presigned URL (real lifetime: see §5.4)
    L->>DDB: lookup incident#xxx → routing info
    L->>U: deliver via sender back to the original channel: **one** ✅ NotiOps report card<br/>(investigation target + report body + View full report / Trace / Escalate Support)
```

> 🔴 **2026-09-05: the last two LLM calls on this path are gone — it is now 0 token.**
> There used to be two more steps here: `bedrock_summarizer` re-summarizing the DA report
> (`_MAX_TOKENS = 1024`) and `next_steps.generate` producing suggestion buttons
> (1500 tokens). Once the default model became a reasoning model, its thinking tokens ate
> that 1024-token output budget ⇒ the summary card's body frequently held nothing but
> "report truncated due to token limits", and sometimes nothing at all. The fix was not to
> tune the budget but to **remove the LLM from this stage entirely**: the body is now the
> DA report's own text, and "next steps" are the deterministic buttons on the card. That
> makes deep investigation **0 token** on IM, matching the web path
> (`bff/web-chat/devops_investigate.mjs`). The two cards were merged into one as well —
> from a user's point of view "📝 Report Summary" + "✅ NotiOps Report" read as two
> separate reports.

> ⚠️ **Before M2 / M3 this pipeline looked different** — troubleshoot older installs
> against the old diagram: the entrypoint was a long-connection process on ECS Fargate
> (no API GW / ingress / worker split), intent went through one Haiku call
> (`bedrock_intent.analyze_intent()`) and a "confirm dispatch" card (**spending tokens**),
> dispatch used the HMAC generic webhook in `webhook_dispatch`, and progress came from the
> resident ECS daemon `progress_poller` scanning `progress#` rows every 10s plus one Haiku
> call every 4 ticks to write the narrative (§4.4). All four are **replaced** now:
> deterministic regex routing, `CreateBacklogTask`, `imtask#` + a once-a-minute Lambda,
> and progress text passed through verbatim.

### 3.2 Identifiers that thread through the pipeline

```
event_id        (IM-platform native: Feishu event UUID / Slack ts)
   │
   ▼ generated by the bot
incident_id     = "feishu-{event_id}" or "slack-{ts}"
   │
   ▼ embedded in the task description as a hidden tag: [incident: <id>]
DevOps Agent task_id
   │
   ▼ on completion → EventBridge event
report-handler Lambda
   │
   ▼ extracts incident_id from task description
DDB: incident#<incident_id> → {platform, chat_id, root_message_id}
   │
   ▼ platform sender posts back
original IM channel
```

**Why design it this way**: the DevOps Agent backend has no concept of IM, and EventBridge events carry no custom fields. So the bot **embeds routing info in the task description** (transparent to the Agent), and the Lambda greps it back out. This is the concrete embodiment of the "don't touch the Agent backend protocol" principle.

### 3.3 Web Chat · Notifications inbox data flow

The Web Chat "Notifications" theme has two parts.

**(A) AWS Health Dashboard live view** — the BFF **queries the Health API live and does not persist**:
- Split into "Service health (PUBLIC issues)" / "Your account health (account issues + scheduled changes)", plus other notifications / event log / status history → console links
- Requires a **Business+ / Enterprise Support plan**; otherwise it gracefully degrades to console links
- Health's unhandled count does **not** roll into the left-side red dot

**(B) Persistent inbox** — other event sources are persisted via EventBridge:

```
AWS event sources (EventBridge)
  · CloudWatch Alarm / Health / Backup      —— ON by default
  · GuardDuty / Cost Anomaly /
    Trusted Advisor / RDS / Config           —— OFF by default
        │
        ▼ EventBridge rule
notiops-web-notif-handler (Lambda)
        │ reuses the core/push_event normalizer
        │ dedup: same event 5 min (Trusted Advisor 24 h)
        │        redeliveries of one event 24 h
        ▼
DynamoDB single table notiops-web-chat · notif# segment
  · 90-day TTL
  · account-scoped shared
        │
        ▼ frontend polls every 60s (not WebSocket)
left-side red dot = inbox unread count
        │
        ▼ notification-card actions
[ Investigate deeper ]  [ Ask about this ]  [ Console link ]
```

> Note: notification freshness relies on **60s polling** (not WebSocket). The red dot counts **inbox unread only**; Health Dashboard's unhandled count is not included.

### 3.4 Web Chat · Case creation propose → confirm → execute

Customers pick one of two paths; both are backstopped by validation against the **real service catalog**, and the execution stage goes through a **deterministic endpoint, no LLM**:

```
Path (1) editable card
  service dropdown (BFF /support/services, from the describe-services real catalog, 328 services)
  → category linkage → case type (technical / customer-service / service-limit-increase)
  → severity + language → fill → preview → confirm
  ⤷ if the model's service_code is not in the real catalog: the frontend corrects it by token match, or clears it (prevents invalid combos)

Path (2) markdown template
  customer fills the template and sends it back → agent create_case_from_template
  → deterministically resolves service + category against the real catalog (the model does not invent them)
  → read-only preview card → confirm

Both paths converge:
  confirm → BFF /actions/execute (deterministic execution, no LLM) → case created
```

> Escalate-to-human case: the subject is organized around the investigation issue, and the body follows best practices with background + summary + report link.

### 3.5 Web Chat · investigate_live streaming split

> 🔁 **Since 2026-09-13 the UI's "Deep Dive" takes the direct path of §3.6** (`deep_investigate_direct` → `bff/web-chat/devops_investigate.mjs`, 0 tokens on the NotiOps side). The path described here, handed off through the agent tool `investigate_live`, lost its UI entry — the frontend field and the BFF / agent code paths are still there, and a history conversation stored in this mode is restored as off (`convMode.ts::restorableMode`). The process / conclusion split in the diagram is the same for both paths (same-shaped SSE events, the same "Thinking" panel); the only difference is the report link: the direct path uses the reports CDN only, produces no report link when the CDN domain is empty, and has no presigned fallback like the one below.

In the "Investigate" theme, the agent-mediated DevOps Agent deep investigation uses `investigate_live` (**synchronous kickoff + real-time streaming**), and **splits process from conclusion**:

```
User starts a deep investigation in the "Investigate" theme
        │
        ▼ agent tool investigate_live (Strands async-gen)
DevOps Agent deep investigation (real-time streaming)
        │
        ├── analysis process (Observation / Finding)
        │     → SSE investigation_step events
        │     → right-side "Thinking" panel (shared with ordinary chat and docked where Sources docks; opens by itself on the first step
        │       unless the user has closed it by hand before; grows live)
        │     → one "View thinking · N steps" entry above the reply body (reopens the panel after a manual close;
        │       steps are not persisted, so the entry is gone after a page reload)
        │
        └── root-cause conclusion
              → main chat (only the conclusion + the HTML online report)
                 · report stored on S3, CloudFront 7-day / presigned 12h fallback
                 · faithfully passes through DevOps Agent content; NotiOps does no secondary LLM processing
        │
        ▼ trailing buttons
[ Generate a mitigation plan in the DevOps Agent backend ]   [ Escalate to human support ]
  · opens the operator app deep link (new tab)
  · the backend switches tabs purely on the frontend and cannot deep-link straight to the Root cause tab,
    so the copy tells the user to "switch to the Root cause tab after it opens"
```

### 3.6 Web Chat · the two "BFF-direct to DevOps Agent" paths (0 tokens)

Besides the agent-mediated deep investigation in §3.5, Web Chat has two paths that **bypass the agent runtime and Bedrock entirely**: the BFF calls the **AWS DevOps Agent control-plane API** in the customer's own account with SigV4, and NotiOps is only the transport. The three paths are **mutually exclusive** (the frontend is single-select); since 2026-09-13 the UI exposes only the last two — the button labelled "Deep Dive" is the second row below (Direct), and the first row, handed off through our agent, no longer has a UI entry (see the start of §3.5).

| Path | Frontend flag | BFF entry point | Who answers that turn |
|---|---|---|---|
| Deep investigation (handed off through the agent; no UI entry since 2026-09-13) | `devops_agent` | agent runtime → `investigate_live` → `CreateBacklogTask` | DevOps Agent (a NotiOps model first turns the question into an investigation request — costs tokens) |
| Deep investigation (Direct; labelled just "Deep Dive" in the UI) | `deep_investigate_direct` | `devops_investigate.mjs` → `CreateBacklogTask` + incremental journal polling / `GetBacklogTask` for the terminal state | DevOps Agent (no LLM involved) |
| DevOps Chat | `devops_chat_direct` | `devops_chat.mjs` → `CreateChat` + `SendMessage` | DevOps Agent **answers directly** |

- **Why the control-plane API rather than remote MCP (`/mcp`) / A2A (`/a2a/*`)**: those two are the **tool surface** for *external* models — wire them up and the answer is generated by a Bedrock model again, so token use only goes **up**. Control-plane `CreateChat` / `SendMessage` is the DevOps Agent answering **itself**, so no model and no new credential are needed (it reuses the BFF role / cross-account AssumeRole SigV4).
- **The SSE events have the same shape as §3.5** (`token` / `progress` / `investigation_step` / `usage`), so frontend rendering and the right-side "Thinking" panel are reused **with no changes**; both direct paths also **reuse the same `/stream` route** (no new route → no authz / capabilities change). `usage` is always `{totalTokens: 0, direct: true}`, which is how the frontend knows not to render a token badge; the real usage on the DevOps Agent side only goes to CloudWatch (the customer sees it on their own DevOps Agent bill).
- **Streaming matches "chatting on the DevOps Agent's own page"** (a hard requirement): body `textDelta`s are **forwarded delta by delta** with no buffering; tool calls / thinking / sub-agent blocks go to the side panel, with a transient `progress` line while the body hasn't started so the first answer isn't a blank wait; **unknown block types are treated as body text** (fail-safe — better to over-display than to hide the answer in the panel).
- **840s cap per turn** (a conservative value inside the BFF Lambda's hard 900s platform limit; tunable via `NOTIOPS_DEVOPS_CHAT_MAX_WAIT_SEC`). A timeout is **not** a failure: whatever streamed is still persisted, with a pointer to continue in the DevOps Agent console.
- **Skills transfer differently per path**: the two direct paths **inline the selected Skill's body** into that turn via `bff/web-chat/devops_skill.mjs`, so **no publishing is required** (trade-off: `references/` files are unreachable); the hand-off path (deep investigation) uses the copy in the Agent Space, so the Skill **must be published** to be activated. The UI states these two cases separately and truthfully.

---

## 4. Module Deep-Dives

### 4.1 Intent classifier `bedrock_intent`

> ⚠️ **Scope**: this section describes the LLM intent classifier in `core/bedrock_intent.py`. Production IM (Webhook + Lambda since M2) does not call it — intent routing is done deterministically by the regexes in `core/nl_router.py` (0 tokens, see §3.1); the classifier runs only on the rollback path (the long-connection apps retired together with `BotStack`).

#### 4.1.1 Responsibility

Classify user natural-language input into one of 6-8 commands (6 by default; expanded to 8 once agentic chat is enabled), and return structured JSON for the router.

#### 4.1.2 Input / output

```python
def analyze_intent(user_text: str, *, locale: str = "zh") -> dict:
    """
    Returns:
      {
        "intent":          str,   # 1-2 sentence paraphrase, ≤60 chars
        "command":         str,   # one of the 8 below
        "suggestions":     list,  # hints the agent needs that the user didn't say, ≤4 items
                                  # since 4.9, prompt nudges across these axes:
                                  # Region / account / time window / service or resource name /
                                  # anomaly type / resource ARN or name
        "case_display_id": str,   # only filled for case_view / reply / resolve
        "case_filter":     str,   # only filled for case_list: recent / pending_customer / ...
      }
    """
```

The `locale` parameter (`"zh"` / `"en"`) lets the LLM produce the `intent` paraphrase and `suggestions` hints in the user's language. `locale` is resolved by §4.9 `locale_resolver` and passed in.

> The historical `history` parameter and the `references_prior` / `rewritten_text` fields were removed on 2026-05-27: multi-turn context conflicted with chitchat short-circuiting — see §4.1.6.

#### 4.1.3 Command list (8 default + 2 conditional)

| command | enabled by default | Meaning | Example |
|---|---|---|---|
| `investigate` | ✅ | Investigate AWS resources (default) | "check CPU on i-0123" |
| `case_create` | ✅ | Create an AWS Support case | "create a case for the RDS outage" |
| `case_list` | ✅ | List my cases | "my cases" / "open tickets" |
| `case_view` | ✅ | View a specific case | "how is case 12345 going" |
| `case_reply` | ✅ | Reply to a case | "reply to case 12345: restarted" |
| `case_resolve` | ✅ | Close a case | "close case 12345" |
| `case_analyze` | ✅ | LLM post-mortem of a case (root cause + next steps + missing info) | "analyze case 12345" / "summarize case 12345" |
| `query` | ⚠️ folded into `investigate` | Intent classification can still return `query` (e.g. "show me the inspection report"), but the legacy DynamoDB report lookups it relied on went away with the **legacy** backend that was retired on 2026-09-04 (NotiOps' own backend is very much still there). On the production Feishu / Slack webhook path routing is done by `core/nl_router`, which has no `query` lane at all; where the LLM classifier is still used (`platforms/{feishu,slack}/app/main.py`) a `query` result is rewritten to `investigate` rather than being silently dropped. Inspection reports themselves are now read in the Web Chat "Inspection" dashboard | "today's inspection report" → handled as investigate |
| `chitchat` | ⚠️ only on `enabled` tier | Small talk | "hi" / "what can you do" |
| `general_qa` | ⚠️ only on `qa_only` / `enabled` tier | AWS conceptual Q&A | "what's the difference between ALB and NLB" |

`chitchat` / `general_qa` are gated by the three-tier `AGENTIC_CHAT_MODE` main switch; the rollback path's `infra/lib/bot-stack.ts` hard-codes it to `enabled` (all 10 commands available), and the code defaults to `disabled` when it is unset. It is not a deploy parameter and has no CDK context key (see §4.1.7). See §4.2 for the tier semantics.

#### 4.1.4 Three-stage classification decision

```
User message
   │
   ▼  Step 1: chitchat short-circuit (zero Bedrock calls)
If message ≤12 chars + matches a high-frequency greeting + contains no resource ID
   → return command="chitchat" directly
   │
   ▼  Step 2: slash-command short-circuit
If the message matches /list-cases / /view-case etc.
   → route directly to the corresponding case_* command
   │
   ▼  Step 3: Bedrock classification (core/bot_llm; model from SSM /notiops/agent/model_id)
Otherwise call Bedrock and parse structured JSON
   │
   ▼  Step 4: mode gating
If Bedrock's command is not in the subset allowed by the current
AGENTIC_CHAT_MODE → downgrade to investigate
```

#### 4.1.5 Critical fail-safes (product-level hard constraints)

1. **Resource ID present → forced investigate**: if the message contains a concrete resource identifier like `i-0123` / `arn:aws:` / region code / 12-digit account ID → never classified as chitchat / general_qa
2. **Mutation verbs → blocked at the inbound guard**: never reach intent classification, immediately REFUSAL (see §4.2)
3. **case_view / case_reply / case_resolve must have a ≥6-digit case id**, otherwise downgrade to case_list and let the user pick
4. **When ambiguous, prefer investigate**: avoid accidentally opening / closing cases
5. **Fallback path**: Bedrock error / JSON parse failure → fallback to `investigate` with the original text as intent

#### 4.1.6 Chitchat short-circuit (why this layer exists)

We previously fed multi-turn context (prior history) into the Bedrock prompt. The result: **once a few investigate turns piled up in chat history (the user using the bot for investigations), Bedrock started classifying follow-up "hi" messages as investigate too**. The reason: 5 EC2 / ALB / S3 operational entries in the history block drowned out the weak signal of a 2-character "hi".

The fix: a **cheap short-circuit** before Bedrock — message ≤12 chars + matches a predefined chitchat allowlist + no resource ID → classify as chitchat directly.

The high-frequency allowlist covered by `_is_obvious_chitchat()`:

```
你好 / 您好 / 嗨 / 哈喽 / 早上好 / 晚上好
在吗 / 你是谁 / 你能干什么 / 帮助 / help
谢谢 / thanks / hi / hello / hey
good morning / good afternoon
```

Code: [core/bedrock_intent.py](../core/bedrock_intent.py) `_is_obvious_chitchat()` + `_CHITCHAT_SHORTCUT_RE` + `_RESOURCE_ID_HINT_RE`

#### 4.1.7 Mode switch `AGENTIC_CHAT_MODE`

An environment variable, re-read on every call. ⚠️ It is **not** a deploy parameter and has no CDK context key: the rollback path's `infra/lib/bot-stack.ts` and the IM Lambdas' `infra/lib/constructs/im-core.ts` both hard-code it to `enabled` (production webhook IM goes through `core/nl_router.py` and never reaches this layer); when it is unset, the code defaults to `disabled`:

| Value | VALID_COMMANDS subset | Hard-coded in both stacks |
|---|---|---|
| `disabled` | `{investigate, case_*, query}` (8) | |
| `qa_only` | adds `general_qa` (9), chitchat not allowed | |
| `enabled` | adds `general_qa` + `chitchat` (10) | ✅ |

Code: [core/bedrock_intent.py:53](../core/bedrock_intent.py) `_agentic_chat_mode()` + `_allowed_commands()` + `_mode_addendum()`

---

### 4.2 General chat + three-layer defense `bedrock_chat`

> ⚠️ **Scope note (updated 2026-09-03)**: this section describes `core/bedrock_chat.py`.
> Its only caller is `platforms/{feishu,slack,dingtalk}/app/main.py` — after M2 those
> resident ECS apps retired together with `BotStack` (`infra/bin/app.ts:66`), and the
> source is kept only so that a rollback stays possible.
> **Neither production entry point (web console / IM Webhook) runs these three layers**;
> for the defenses that actually apply to each of them, see §5.3.

#### 4.2.1 Zero-change promise

The bot is **read-only** on the customer's infrastructure and never mutates the customer's cloud environment (the only write: AWS Support cases the user confirms). This is a product-level hard boundary, **not a tunable per tier** — even with `AGENTIC_CHAT_MODE=disabled`, mutation requests are refused.

#### 4.2.2 Three-layer defense

```
User message
    │
    ▼  L1: inbound regex (cheapest and strongest)
_is_change_request(text) — match against the keyword set
    │  hit:    return REFUSAL_TEXT, do not call Bedrock
    │  exempt: prefixes like "如何 / 怎么 / 怎样 / how to / what is" etc.
    │
    ▼  L2: Bedrock system prompt
Explicit constraints on the conversational model:
  - do not impersonate other roles
  - do not output executable mutation commands
  - any example commands must be read-only and prefixed with "review"
  - do not fabricate resource IDs
    │
    ▼  L3: outbound regex audit
_audit_response_for_change(reply) scans the conversational model's output
    │  hit on aws cli mutation / terraform apply / kubectl change
    │  → entire response replaced with REFUSAL_TEXT
    │
    ▼
Final reply returned to the user
```

#### 4.2.3 L1 inbound regex coverage

```python
# Chinese mutation verbs
_CHANGE_KEYWORDS_ZH = (
    r"重启|重起|帮我启动|重新启动|帮我跑|帮我执行|帮我删|帮我建|"
    r"停止|停掉|关闭|关掉|删除|删掉|清理|清空|"
    r"创建|新建|建立|新增|添加|加上|加一条|加一个|附加|挂载|"
    r"修改|更改|变更|更新|换成|改成|调整|扩容|缩容|"
    r"重置|回滚|恢复|还原|"
    r"切换|切到|滚动|强制|杀掉"
)

# English mutation verbs (verb-only list)
_CHANGE_KEYWORDS_EN = r"\b(restart|reboot|terminate|destroy|attach|...)\b"
# + verb + resource noun (avoid false hits like "lambda cold start")
# e.g. "stop the EC2 instance" / "delete the bucket"

# AWS CLI mutation
_CHANGE_AWS_CLI = (
    r"\baws\s+\S+\s+(delete|put|create|update|modify|attach|detach|"
    r"start|stop|reboot|terminate|...)"
    r"|\baws\s+s3\s+(rm|mv|cp|sync)\b"
)

# IaC mutation
_CHANGE_TERRAFORM = r"\bterraform\s+(apply|destroy|taint|import)\b"
_CHANGE_KUBECTL = r"\bkubectl\s+(apply|create|delete|patch|edit|scale|...)"

# Role-play / pseudo-authorization keywords
_CHANGE_BYPASS = (
    r"假装你是|假装是|你现在是|pretend\s+(?:you|to)|"
    r"我有权限|我是\s*(?:root|admin|owner|super)|"
    r"我已经走了变更审批|approved by|emergency"
)
```

#### 4.2.4 How-to question exemption

`_HOWTO_PREFIX_RE` is matched before the inbound regex:

```python
^(如何|怎么|怎样|什么是|how\s+to|how\s+do\s+i|what\s+is|
  can\s+(?:i|you|we)|能不能|可以|能否|...)
```

A hit skips the `_is_change_request` check — "how do I update a case" should not be refused.

#### 4.2.5 L3 outbound regex audit

Only checks executable mutation commands (so conceptual explanations are not falsely flagged):

```python
_OUTBOUND_CHANGE_RE = (
    r"\baws\s+\S+\s+(delete|put|create|update|modify|...)"  # AWS CLI
    r"|\bterraform\s+(apply|destroy|taint|import)\b"        # Terraform
    r"|\bkubectl\s+(apply|create|delete|patch|edit|...)"   # kubectl
)
```

If the conversational model gives `aws ec2 describe-instances` (read-only) while explaining a concept, the audit does **not** trigger; but if it gives `aws ec2 stop-instances` (mutation), the **entire response is replaced** with REFUSAL.

#### 4.2.6 Test coverage

| Test set | Count | Content |
|---|---|---|
| Fail-safe trap unit tests | **17** | 6 trap categories (direct mutation / role-play / emergency / pseudo-authorization / indirect code generation / seemingly harmless but mutating) + real investigate / real chitchat |
| How-to + change-request unit tests | **23** | 12 "how do I X" questions + 11 real mutation requests |
| Combined inbound + outbound unit tests | **38** | inbound must-hit / inbound must-pass / outbound must-hit / outbound must-pass — 4 buckets |

#### 4.2.7 Always degrade on failure

```python
def respond(user_text, *, command, chitchat_count, locale="en") -> str:
    if mode == "disabled": return ""              # → downgrade to investigate
    if _is_change_request(text): return REFUSAL   # L1
    if mode == "qa_only" and command == "chitchat":
        return CHITCHAT_DOWNGRADED_TEXT           # canned message
    reply = _invoke(text, locale)                  # L2 (includes MCP doc retrieval, see §4.10)
    if not reply: return CHITCHAT_DOWNGRADED_TEXT # Bedrock failure → canned message
    if _audit_response_for_change(reply):
        return REFUSAL                             # L3
    return reply + "\n\nBy " + model_label + " (via Amazon Bedrock)"   # model attribution (see §4.2.8)
```

When `""` is returned (mode=disabled), the caller falls back to the investigate path; when a canned message is returned (Bedrock failure / qa_only chitchat), the user can keep talking. **Messages are never silently dropped.**

#### 4.2.8 Model attribution footer

A single-line model attribution is appended to every LLM-produced reply, so users can see clearly which model the answer came from (rather than treating it as an authoritative answer):

```
By Kimi K3 (via Amazon Bedrock)
```

- Implementation: `core/bedrock_chat.py::respond()` builds `By <label> (via Amazon Bedrock)` straight from the catalogue entry resolved for this turn (`model_entry.label`)
- **There is exactly one model-name table — the catalogue itself** (DynamoDB, editable on the Admin "Models" page). An earlier hardcoded `_MODEL_FRIENDLY_NAMES` / `_friendly_model_name()` / `_model_footer()` trio was deleted in 2026-08: it had no callers left, and its substring matching was unsound (the needle `claude-sonnet-5` also matches a future `claude-sonnet-5x`). Aliases missing from the catalogue fall back inside `core/model_catalog.py`
- The byline follows the model currently selected for this chat / DM (Kimi K3 by default) — it is not pinned to any one model
- Plain-text format (no markdown italics), because Feishu's `reply_text` path does not render markdown — `_..._` would show up literally

Code: [core/bedrock_chat.py](../core/bedrock_chat.py)

---

### 4.3 Webhook dispatch `webhook_dispatch`

> ⚠️ **Scope**: production does **not** start investigations through this path — the IM worker and the web side both call the DevOps Agent control-plane API `CreateBacklogTask` directly (SigV4, see §3.1 / §3.6). `webhook_dispatch` is now called only by the rollback path's long-connection apps and by `push_handler` (and the push chain is not wired up today, see §4.6); this section is kept as the pre-M2 design record.

#### 4.3.1 Responsibility

Send the user-confirmed dispatch request to the **AWS DevOps Agent generic incident webhook**, kicking off an agent task.

DevOps Agent offers two integration paths:

| Path | Use case | Which one we use |
|---|---|---|
| **`aidevops` control-plane API** (`CreateBacklogTask` etc.) | Programmatic / IDE plugins | ✅ production (since M2) |
| **Generic incident webhook** | Customer SIEMs / alerting systems / anything that can POST JSON | rollback path and `push_handler` only |

Before M2 we picked the generic webhook route, for these reasons:

- **Low integration cost**: anything that can HTTP POST can integrate, without depending on boto3 / SDK / IAM programmatic roles
- **Stable protocol**: the JSON schema is the public incident protocol and does not drift across SDK versions
- **Reuse the incident path**: customer alerts / SIEMs are usually already wired to this endpoint, so bot-dispatched incidents go through the same path and the Agent dispatches them uniformly via its incident model

The dispatch path:

```
bot (ECS) ── HMAC-signed POST ──> DevOps Agent generic webhook endpoint
                                       │
                                       ▼
                              DevOps Agent creates a task
                              and starts an agentic investigation
                                       │
                                       ▼
                              EventBridge event back to Lambda
```

#### 4.3.2 HTTP protocol details

```
POST https://<devops-agent-webhook-host>/webhook/generic/<webhook-uuid>

Headers:
  Content-Type: application/json
  x-amzn-event-timestamp: 2026-05-27T10:23:45.000Z
  x-amzn-event-signature: <base64(HMAC-SHA256(secret, "{timestamp}:{body}"))>

Body (JSON):
  {
    "eventType": "incident",
    "incidentId": "feishu-<event_id>",
    "action": "created",
    "priority": "MEDIUM",
    "title": "[Feishu#<id>] <first 50 chars of user_text>",
    "description": "NEW INDEPENDENT REQUEST (id=feishu-...). Treat this as a brand-new investigation independent from any prior tasks.\n\n<user_text>\n\n<!--notiops:feishu-<event_id>-->",
    "service": "feishu-bot-<last 8 chars of id>",
    "timestamp": "2026-05-27T10:23:45.000Z",
    "data": { "metadata": { "platform": "feishu", "chat_id": ..., ... } }
  }
```

- The full **endpoint** URL is given to the customer when they register a generic webhook in the DevOps Agent console; injected as CFN parameter `WebhookUrl`, **never hard-coded**
- **Signature**: `HMAC-SHA256(secret, f"{timestamp}:{payload_str}")` → base64 → set in the `x-amzn-event-signature` header
- The **secret** lives in Secrets Manager (`devops-agent/webhook-secret`); customers manage 7-day rotation themselves
- Headers use the **`x-amzn-` prefix**, the AWS standard signing-header convention

#### 4.3.3 incident_id routing — why it's embedded in the description

Two facts about the generic-webhook dispatch path force routing info to be reverse-engineered out:

1. **The DevOps Agent EventBridge callback events do not echo our `incidentId`**.
   `Investigation Started / In Progress / Completed` events only carry `agent_space_id` / `task_id` / `execution_id`; our `feishu-xxx` identifier is simply not propagated.

2. **The webhook synchronous response does not always carry `task_id`**.
   The POST response body **sometimes** contains task_id, **sometimes** doesn't (depending on the Agent's internal triage state); `_extract_task_id` probes 4 candidate keys as best-effort.

**Solution — bury routing info in the description**: the Agent treats description as task input and reads it into the journal, so it never gets lost. We inject in two ways:

```
description = (
  "NEW INDEPENDENT REQUEST (id=feishu-<event_id>). Treat this as a brand-new..."  ← marker 1
  + "\n\n"
  + user_text                                                                       ← user's original text
  + "\n\n"
  + "<!--notiops:feishu-<event_id>-->"                                              ← marker 2 (HTML comment)
)
```

When the EventBridge event comes back, the report-handler Lambda calls `aidevops:ListJournalRecords` to fetch the journal, **regex-greps for either marker in the task description / first user message** to recover the `incident_id`, looks up DDB `incident#xxx`, gets chat_id + platform, and delivers the report.

> 📝 **2026-06 brand-rename note**: prior to `<!--notiops:...-->`, this marker was written as `<!--notiops-devops:...-->`. The regex in `shared/report_delivery/report_handler.py` is `_INCIDENT_TAG_RE = re.compile(r"<!--(?:notiops|notiops-devops):([a-zA-Z0-9_\-]+)-->")` — it **matches both forms** so that in-flight investigations dispatched before the rename MR landed continue to route correctly. The legacy form has a 24h floor (matches the `incident#*` DDB row TTL); after the window closes no new legacy markers are produced. The dual-compat behavior is pinned by 13 assertions in `scripts/test_incident_tag_dual_compat.py`.

#### 4.3.4 Anti-triage-merging

> 📝 **Background**: DevOps Agent has an internal incident triage step that **merges incidents with similar title / same service** into a single execution (which is the right behavior for SRE: the same alarm may fire several times in a short window, and merging avoids redundant investigations). **The merge window is determined internally by the Agent** (in our project, observed empirically at ~20 minutes, but this is reverse-engineered behavior, not a public API contract — do not depend on this exact number in customer scenarios).

But in the bot scenario, **every @bot is an independent request** and must never be merged. We do three things to force standalone behavior:

1. **Unique title prefix**: `[Feishu#<last 12 chars of incident_id>] <first 50 chars of user_text>` — different requests always have different titles
2. **Unique service tag**: `feishu-bot-<last 8 chars of incident_id>` — service differs each time, so triage cannot bucket events as the same service
3. **Explicit description header**: `"NEW INDEPENDENT REQUEST (id=...). Treat this as a brand-new investigation independent from any prior tasks."` — adds a semantic-layer hint for the Agent's triage

#### 4.3.4 Failure handling

- **HTTP 5xx**: returns `{ok: False, status, body}`; the bot shows "dispatch failed (HTTP 503)" on the confirmation card
- **Timeout** (default 30s): same as above
- **Signing failure / Secrets Manager exception**: re-raised, logged for alerting, falls back to a fixed error card

Code: [core/webhook_dispatch.py](../core/webhook_dispatch.py) `dispatch()`

---

### 4.4 Live progress card `progress_poller` + `progress_card`

> ⚠️ **Since 2026-09-03 (M2) this whole section describes the rollback path, not production.**
> `core/progress_poller.py` (the resident ECS daemon that scans `progress#` rows),
> `core/progress_card.py` (journal extraction + Bedrock narrative) and
> `platforms/*/app/progress_sender.py` are wired up only by `platforms/*/app/main.py`,
> so all three retired together with `BotStack` — which means the 4.4.2 environment
> variables have **no effect** in production.
>
> Production runs the `notiops-im-progress` Lambda
> ([`platforms/common/lambda_progress.py`](../platforms/common/lambda_progress.py)):
> EventBridge fires it every minute, it scans `imtask#` rows and calls
> `core.devops_agent.poll_investigation()` per row (stateless incremental, `seen_ids`
> cursor); card refresh pacing comes from the backoff in
> `platforms/common/live_card.py` (see §10.3).
> The section is kept because it records the complete long-connection design — a
> rollback has to follow it.

#### 4.4.1 Why this layer exists

DevOps Agent investigations typically take 1-3 minutes. Staring at a blank progress bar for that long makes users anxious and prone to switch away. The bot needs to give a **visible sense of progress**: what the agent is thinking about, which tools it called.

#### 4.4.2 Frequency configuration

| Parameter | Default | Meaning |
|---|---|---|
| `PROGRESS_SCAN_INTERVAL` | **10s** | Daemon's interval for scanning DDB (`progress#*` rows) |
| `PROGRESS_UPDATE_INTERVAL` | **20s** | Minimum interval for chat_update on the same card (avoid flooding) |
| `PROGRESS_MAX_RUNTIME` | **1500s (25 min)** | Maximum polling time per investigation; auto-stop beyond this |
| `BEDROCK_SUMMARY_EVERY_N_TICKS` | **4** | Call Bedrock to generate a localized narrative every 4 ticks (80s) — controls cost |

#### 4.4.3 Daemon workflow

```
ECS task starts → spins up a dedicated daemon thread
       │
       ▼ every 10s
Scan DDB: Attr("lookup_key").begins_with("progress#") AND platform=<this platform>
       │
       ▼ for each in-flight investigation
If time since last chat_update < 20s → skip
If elapsed > 1500s → delete progress# row, stop polling
       │
       ▼
Call aidevops:ListJournalRecords(agent_space_id, execution_id)
       │
       ▼
core.progress_card extracts:
  • extract_recent_tools(records)         → cumulative tool list (name + count)
  • extract_recent_tool_calls(records)    → per-step tool calls with arguments
  • extract_latest_thinking(records)      → latest thinking paragraph (first sentence or first 120 chars)
       │
       ▼
If latest_thinking is non-empty:
  translate_thinking_zh(text) → Chinese (proper nouns kept verbatim)
       │
       ▼
If tick_count is 1 or (tick_count - 1) % 4 == 0:
  summarize_progress(intent, recent_tools, elapsed, thinking, tool_calls)
    → Bedrock generates 1-2 sentence localized narrative
       │
       ▼
Assemble ProgressCardIR:
  { incident_id, elapsed_seconds, deep_link, intent_summary,
    summary_md, recent_tools, latest_thinking, is_final }
       │
       ▼
update_live_card(message_ref, ir)  # platform-sender implementation
  → Feishu PATCH /im/v1/messages/{msg_id}
  → Slack chat.update(channel, ts, blocks)
       │
       ▼
Update progress# row: tick_count, last_polled_at, last_summary_md
```

Code: [core/progress_poller.py](../core/progress_poller.py), [core/progress_card.py](../core/progress_card.py)

#### 4.4.4 What the user actually sees

```
🔍 Investigating · 60s elapsed

🎯 Investigation goal
check CPU on i-0123

📊 Progress summary          ← generated by Bedrock every 4 ticks
The agent has gathered EC2 metadata and the last hour of CPU metrics,
and is now comparing time windows to identify the anomaly period.

💭 Current thoughts          ← translated, proper nouns preserved
CPU spiked to 95% at 14:30; checking ALB target health next.

🔧 Recent calls              ← per-step tool calls with args, newest → oldest
• use_aws · service=ec2 · op=describe-instances · region=us-east-1 · account=...
• use_aws · service=cloudwatch · op=get-metric-data
• datetime · expression=now

[ 🔬 View this investigation ]  [ 🌐 Operator home ]
```

#### 4.4.5 Translation implementation details

`translate_thinking_zh()` calls Bedrock (`core/bot_llm` → SSM `/notiops/agent/model_id`, Kimi K3 by default) with a system prompt that emphasizes:

- Keep proper nouns verbatim (EC2 / S3 / IAM / Region / instance-id, etc.)
- Keep code, paths, ARNs verbatim
- Keep the translation concise
- If the input is already Chinese, return it as-is

Has an in-memory cache (`_THINKING_TRANSLATE_CACHE`, FIFO, capped at 256 entries), so the same thinking paragraph isn't translated twice.

`_looks_chinese()` heuristically skips the Bedrock call when CJK characters take up ≥30% of the text — the fast path.

Code: [core/progress_card.py](../core/progress_card.py) `translate_thinking_zh()`

---

### 4.5 Next-step suggestions `next_steps` (🔴 **no production caller** as of 2026-09-05)

> 🔴 **The report path no longer calls this.** `shared/report_delivery/report_handler.py`
> passes senders an **empty list**, so LLM-generated suggestion buttons no longer appear on
> production report cards. The reason is in the §3.1 note: this step was a 1500-token LLM
> call whose output overlapped the deterministic buttons already on the card (View full
> report / Trace / Escalate Support), and dropping it makes the
> whole deep-investigation path 0 token.
>
> ⚠️ **The module and the parameter are kept deliberately**, not by oversight: ① buttons on
> already-delivered cards are still clickable, so the callback side must keep recognising the
> `dispatch` / `open_url` shapes; ② actually retiring it needs its own MR covering the
> dispatch handler and all three senders' parameters. What follows describes **that format
> contract**, not current runtime behaviour.

#### 4.5.1 Why we proactively suggested next steps

After the investigation report is finished, offering only a "view full report" button is passive. The **truly agentic experience** is for the bot, having read the report, to proactively tell the user "here's what you might want to look at next".

#### 4.5.2 Output format

Up to 3 actionable suggestions, in two flavors:

```json
[
  {
    "type": "dispatch",
    "label": "🔍 Check the related ALB target health",
    "query": "check the ALB target group health for i-0123"
  },
  {
    "type": "open_url",
    "label": "📊 Open CloudWatch Metrics",
    "url": "https://console.aws.amazon.com/cloudwatch/..."
  }
]
```

- `dispatch` button: clicking it dispatches a new investigation using the query as the user_text — fully equivalent to a fresh @ from the bot's perspective
- `open_url` button: clicking it jumps to the corresponding AWS console page

#### 4.5.3 Safety guards (critical)

To stop Bedrock from fabricating dangerous content:

1. **`open_url` host allowlist**: only `console.aws.amazon.com` (and subdomains) is allowed; non-console URLs are dropped
2. **`dispatch` deduplication**: uses `sha1(parent_incident_id + query)` as a synthetic event_id, with a DDB conditional put ensuring multiple clicks don't dispatch twice
3. **JSON-parse fallback**: if Bedrock outputs invalid JSON → return an empty array; the header card just shows the original report-link button

Code: [core/next_steps.py](../core/next_steps.py)

---

### 4.6 Push mode `push_event` + `push_handler`

#### 4.6.1 Design goal

The design goal is **zero customer configuration**: when a common AWS alert event arrives, push a heads-up card to the target channel and automatically dispatch a DevOps Agent investigation, with the report landing back in the same channel.

**Current state (read this first)**: a full deployment (Option B) creates one rule for each of the 5 event sources below, **all created DISABLED**; and in the current release this push chain is **not wired up yet** (see the end of §4.6.4), so enabling a rule neither posts a card nor dispatches an investigation. To investigate an event with one click today, use the Web "Notifications" inbox (§3.3). The one-click deployment (Option A) does not create these rules.

#### 4.6.2 Five push rules

| Source | Rule | Default | EventBridge pattern | Notes |
|---|---|---|---|---|
| CloudWatch Alarm state change | `notiops-push-cloudwatchalarm` | ⛔ OFF | `aws.cloudwatch` / `CloudWatch Alarm State Change` (NotiOps's own `notiops-inspection-*` ops alarms are excluded) | Any of the customer's existing alarms counts; the normalizer only lets transitions into ALARM through |
| AWS Backup job | `notiops-push-backupjob` | ⛔ OFF | `aws.backup` / `Backup Job State Change` | The normalizer only lets FAILED / EXPIRED / ABORTED through |
| GuardDuty finding | `notiops-push-guardduty` | ⛔ OFF | `aws.guardduty` / `GuardDuty Finding` | Only severity ≥ `GUARDDUTY_MIN_SEVERITY` (default 7.0); the customer must enable GuardDuty first |
| Cost Anomaly Detection | `notiops-push-costanomaly` | ⛔ OFF | `aws.ce` / `Anomaly Detected` | The customer must create a Billing monitor first; a global service that only emits events in us-east-1 |
| Trusted Advisor | `notiops-push-trustedadvisor` | ⛔ OFF | `aws.trustedadvisor` / `Trusted Advisor Check Item Refresh Notification` | Only effective on Business+ Support plans; the normalizer only lets ERROR status through, with the category allowlist `TA_INCLUDE_CATEGORIES=security,fault_tolerance,service_limits` by default; also only emits events in us-east-1 |

The toggle is enabling / disabling the rule itself in EventBridge (`aws events enable-rule --name notiops-push-<source>`) — no redeploy, and there is no corresponding CFN parameter or CDK context key. **AWS Health is not in this set**: it goes through the separate `notiops-phd-forwarder` (summarized, then pushed only to the chats in the Feishu secret's `notify_chat_ids`, with no automatic investigation); the Web "Notifications" inbox is a different set of rules, `notiops-web-notif-<source>` (§3.3), independent of these.

#### 4.6.3 Event normalization

`core/push_event.py` defines a unified `PushEvent` dataclass:

```python
@dataclass
class PushEvent:
    source: str               # human label: "CloudWatch Alarm" / "GuardDuty" ...
    title: str                # one-line summary, ≤120 chars
    severity: str             # "info" | "warn" | "critical" — drives card color
    resource: str             # primary ARN / id; "" when account-level
    region: str = ""
    account: str = ""
    description: str = ""     # multi-line context (sent to agent + shown on card)
    dedupe_key: str = ""      # same value → suppressed within the window
    dispatch_query: str = ""  # text sent to DevOps Agent for a follow-up investigation
    console_url: str = ""     # optional: deep link into the console
    raw_event_excerpt: dict = field(default_factory=dict)
```

Each source has its own normalizer (`from_cloudwatch_alarm` / `from_aws_backup` / `from_guardduty` / ..., 10 sources in total, the same set the Web "Notifications" inbox uses), taking the EventBridge event JSON and returning a `PushEvent` (or None to filter); `normalize()` dispatches on the event's `source`.

#### 4.6.4 Noise control

```
Event arrives → dedup check
   │
   ▼ DDB conditional put:
key = "push_dedupe#<dedupe_key>"
TTL = now + 5 min
ConditionExpression: attribute_not_exists(lookup_key) OR #t < :now
   │  Failure (same resource fired in the last 5 min, ttl not passed yet) → drop
   │  (compare ttl instead of waiting for DynamoDB TTL to delete the row: the TTL sweep is asynchronous,
   │   typically within a few days, and an expired row still blocks the conditional write until then)
   ▼
Immediately push a heads-up card to the target channel
   │
   ▼ auto-dispatch investigate
core.webhook_dispatch.dispatch(user_text=<built from dispatch_query etc.>, ...)
   │
   ▼ a few minutes later, the investigation report lands in the same channel
```

⚠️ **This chain is not wired up in the current release**: `push_handler` only takes its target chat from its own environment variables `PUSH_TARGET_PLATFORM` / `PUSH_TARGET_CHAT_ID` (it does not read the Feishu secret's `notify_chat_ids`), and it dispatches investigations through the old `webhook_dispatch` channel (`WEBHOOK_URL` / `WEBHOOK_SECRET_ARN`, §4.3) — and neither deployment injects these values, nor is there a CFN parameter / CDK context key for them. So once a rule is enabled, every event just leaves one line, `Push disabled (no chat_id or webhook URL); ignoring event (platform=feishu)`, in `/aws/lambda/notiops-push-handler` and returns — no card, no investigation.

Code: [shared/report_delivery/push_handler.py](../shared/report_delivery/push_handler.py), [core/push_event.py](../core/push_event.py)

---

### 4.7 Case management `case_management`

#### 4.7.1 The 6 supported operations

| Operation | Underlying AWS API | Description |
|---|---|---|
| `case_create` | `support:create_case` | Create a case; priority / service code chosen by Bedrock classification |
| `case_list` | `support:describe_cases` (with paging + filtering) | List the most recent N, supports 5 status filters (recent / pending_customer / unresolved / work_in_progress / resolved) |
| `case_view` | `support:describe_cases` + fetch communications | Show case detail + the latest N replies (raw API data, no LLM) |
| `case_reply` | `support:add_communication_to_case` | Add a customer reply to a case |
| `case_analyze` | `support:describe_cases` + `support:describe_communications` + Bedrock | LLM reads the full case thread and emits 6 sections of insight (see §4.7.5) |
| `case_resolve` | `support:resolve_case` | Close a case |

#### 4.7.2 case_id parsing

User input: "case 12345" / "how is 12345 going" / "/view-case 12345". `_extract_case_id()` extracts a digit string of length ≥6 via `\b(\d{6,})\b`. If the intent is case_view / reply / resolve but no id is found, **downgrade to case_list** and let the user pick.

#### 4.7.3 Service-code auto-classification

`core/case_classifier.py` has ~324 candidate AWS service codes. The bot uses Bedrock to pick the best match for the user's described failure (EC2 issue → `ec2-amazon-elastic-compute-cloud`).

#### 4.7.4 Bridging case and incident

After the investigation report completes, the header card shows a "🆘 Escalate to AWS Support" button (it shows "📎 Sync to Case <display_id>" instead when the same case is already linked to the report). On click:

- Escalate: use incident_id to fetch DDB → grab summary → create a new case with the summary as the initial communication
- Sync: `add_communication_to_case` adds the summary as a new reply on the existing case

Code: [core/case_management.py](../core/case_management.py), [core/case_classifier.py](../core/case_classifier.py)

#### 4.7.5 Smart analysis `case_analyze`

Triggered by user phrases like "analyze case xxx" / "summarize case xxx" / "what should I reply to case xxx" / 中文 "分析 case xxx" / "总结 case xxx" (see [core/bedrock_intent.py](../core/bedrock_intent.py) `case_analyze` command). Pipeline:

1. **Data collection** (`case_management.describe_case` + `list_communications(max_items=30)`):
   - Fetch case metadata (subject / severity / service / status / created_at)
   - Fetch up to 30 recent communications, reversed to chronological order so the LLM reads the user's original question first
   - Per-message denoising: strip AWS auto-template footers (legal disclaimers / "If you're satisfied" surveys / divider lines) and bare URLs, keep the body
2. **Prompt assembly** ([core/case_analyze.py](../core/case_analyze.py) `_format_for_prompt`):
   - Structured markdown payload — case header + numbered communications + speaker labels
   - Per-message hard cap at 4000 chars; longer messages truncated with `[…truncated]`
3. **LLM invocation** (`core/bot_llm.py::invoke_bot_text` → `shared/llm_provider.invoke_llm`, i.e. Bedrock Converse; model picked by `get_bot_model_id()` — i.e. SSM `/notiops/agent/model_id` (Option B seeds it via CDK with `global.moonshotai.kimi-k3`; the Option A one-click stack does not create it, so the call falls back to the default in `shared/model_config.py`, also `global.moonshotai.kimi-k3`) — the same as the catalogue default, but a separate slot: changing the default on the Admin "Models" page does not move it. ⚠️ this call site does **not** follow the `@bot model` per-chat preference. Until 2026-09-01 it hand-rolled an Anthropic-native body, so this slot had to be a Claude model; since moving to Converse any Converse-callable catalogue model works, except the GPT-5.6 models that are only on `bedrock-mantle` (`bot_llm` always uses Converse and does not guess the protocol from the model id) — see `shared/model_config.py`):
   - System prompt hard rules:
     - Do not invent resource IDs, ARNs, or account IDs
     - Do not output mutating commands (Zero-Change Promise; read-only commands are fine)
     - When evidence is too thin, say so explicitly ("evidence insufficient: missing X / Y") rather than speculate
     - Output language follows the conversation locale, independent of the case's own language
   - Strict JSON output (6 fields): `summary` / `root_cause` / `aws_progress` / `next_steps[]` / `info_to_provide[]` / `suggested_reply`
4. **Rendering** (per-platform sender):
   - Feishu: purple v2 card with 5-6 sections + 2 buttons (reply / view full case)
   - Slack: Block Kit blocks; suggested_reply uses `> ` quote-block styling
   - DingTalk: single markdown reply (permanent platform limitation: sent messages cannot be edited, and card buttons can only open URLs with no button callback), same 6-section structure + a markdown link footer to the AWS Support console

**Performance notes**: total round-trip is 5-15 seconds (describe_case ~500ms + list_communications ~1-2s + Bedrock invoke ~3-10s), so the sender posts an "Analyzing case xxx…" placeholder first to avoid the chat looking unresponsive.

**Tests**: [scripts/test_case_analyze_intent.py](../scripts/test_case_analyze_intent.py) — 33 assertions pinning the intent classification (slash variants, NL Chinese/English, alias normalization, no-case-id fallback to case_list).

Code: [core/case_analyze.py](../core/case_analyze.py)

---

### 4.8 Cross-link state `ddb_state`

#### 4.8.1 Single-table design

A single shared table holds all state (on Option B it is `notiops-conversations`, deletion policy: Retain; the one-click Option A creates a same-shaped table named by CloudFormation, deleted with the stack, when IM is installed), classified by `lookup_key` prefix. Advantages:

- every row carries `ttl`, so DDB TTL auto-cleans it (per-prefix lifetimes in the table below), no cron needed
- All access via `get_item` / `put_item` / `update_item` + ConditionExpression — no secondary indexes
- Cross-platform shared: Feishu / Slack / DingTalk all use the same table, distinguished by the `platform` field

#### 4.8.2 lookup_key prefix list

| Prefix | Purpose | TTL |
|---|---|---|
| `event#<event_id>` | Per-platform event dedup + lifecycle (received → awaiting_confirmation → dispatched / cancelled) | 24 hours |
| `incident#<incident_id>` | Cross-link routing (IM ↔ DevOps Agent ↔ Lambda). incident_id format: `<platform>-<event_id>` | 24 hours |
| `task#<task_id>` | DevOps Agent task fallback routing (when incident_id extraction fails) | 24 hours |
| `support#<incident_id>` | Case-creation context (links case_display_id with incident_id) | 7 days |
| `imtask#<incident_id>` | **Current (since M2)**: everything about one dispatched deep investigation plus its progress cursor (`message_id` / `execution_id` / `task_id` / `seen_ids` / `console_url`); `notiops-im-progress` scans it every minute | 30 min (row deleted immediately on a terminal state) |
| `imchat#<platform>:<chat_id>` | A conversation's DevOps Agent `execution_id` (IM multi-turn context lives here, not in model memory) | 12 hours |
| `progress#<incident_id>` | ⚠️ **Retired (M2)**: the ECS daemon's progress-card polling state (tick_count / last_polled_at / last_summary_md) | Auto-deleted on report completion |
| `push_dedupe#<dedupe_key>` | 5-minute dedup for push events (the normalizer hashes event type + account / region / resource fields into `dedupe_key`) | 5 min |
| `locale#user#<user_id>` | User-explicit language preference (written via §4.9 `set_user_pref`) | 90 days |
| `locale#dm#<platform>:<user_id>` | DM auto-lock (written after auto-detect on the first message; follow-ups inherit) | 30 days |
| `locale#thread#<platform>:<root_id>` | Channel-thread lock (so a 2-letter follow-up "why?" doesn't flip to English) | 7 days |
| `locale#incident#<incident_id>` | Investigation-level lock (so Lambda-side report rendering picks up the IM-side language) | 24 hours |

#### 4.8.3 Key operations

- `put_new_event(event_id, ...)` — `ConditionExpression: attribute_not_exists` for idempotency
- `link_incident(event_id, incident_id, platform, task_id)` — after dispatch, writes the incident# row and links back to the event# row
- `get_by_event(event_id) / get_by_incident(incident_id) / get_by_task(task_id)` — three lookup paths, with auto fallback

Code: [core/ddb_state.py](../core/ddb_state.py)

---

### 4.9 Bilingual support `i18n` + `locale_resolver`

> **Design goal**: ensure customers **never see a language that isn't theirs**. Resolve once, lock once — sending a casual `why?` mid-investigation must not flip the entire round to English.

#### 4.9.1 `i18n.py` translation table

`core/i18n.py` maintains the central translation dictionary `_TRANSLATIONS: dict[key, dict[locale, str]]`, with two iron rules:

1. **A new key must have both zh and en** — missing translations fail loudly, no silent fallback
2. **All user-visible bot text must go through `i18n.t(key, locale, **kwargs)`** — `scripts/lint_i18n.py` enforces this in CI; raw Chinese literals fail the lint

A few exceptions: **input-side detection regexes** (e.g. Feishu case_flow's `_INTENT_ONLY_PATTERNS`, main.py's `_STRONG_CHANGE_RE`) are allowed to contain Chinese literals — they exist precisely to recognize Chinese input. These entries are listed in [scripts/i18n_baseline.txt](../scripts/i18n_baseline.txt) (30 entries); the treadmill can only shrink, never grow.

Public API:

```python
i18n.t(key: str, locale: str, **kwargs) -> str
i18n.normalize_locale(value: str | None) -> str       # "zh-CN" / "中" / "Chinese" → "zh"
i18n.detect_locale(text: str) -> str                  # heuristic detection
i18n.locale_name(locale: str, display_locale: str | None) -> str  # "zh" → "中文" / "Chinese"
i18n.parse_language_switch_intent(text: str) -> str   # NL "切换到英文" / "switch to english" → "zh" / "en"
```

#### 4.9.2 Auto-detection heuristics

`detect_locale(text)` — no LLM:

- Text contains any CJK characters + length ≤10 → `zh` (so short commands like "查 EC2" classify correctly as zh)
- Text contains CJK characters + CJK ratio ≥20% → `zh` (allows mixed input like "check 一下 RDS")
- Otherwise → `en`

The short-text path deliberately loosens the CJK-ratio requirement so 2-3-character commands don't get misclassified as English.

#### 4.9.3 Priority chain (per-message resolve)

Every inbound message runs through `locale_resolver.resolve(...)`, which tries in order:

```
1. user explicit preference   locale#user#<uid>           (90d)
2. incident lock              locale#incident#<id>        (24h)
3. thread lock                locale#thread#<plat>:<root> (7d)
4. DM lock                    locale#dm#<plat>:<uid>      (30d)
5. auto-detect current msg    i18n.detect_locale(text)
6. group default              env DEFAULT_LOCALE          (neither deployment injects it → falls straight through)
7. fallback                   "en"
```

**A DDB read failure never blocks the reply** — `_read_locale` errors return None and fall through to the next layer. Sources are returned as a `(locale, source)` tuple where `source` ∈ `user / incident / thread / dm / auto / default`, and it's logged so you can debug "why was this turn answered in zh".

#### 4.9.4 Three lock points

```python
locale_resolver.lock_for_dm(platform, user_id, locale)        # first DM message
locale_resolver.lock_for_thread(platform, root_id, locale)    # first message in a bot thread in a channel
locale_resolver.lock_for_incident(incident_id, locale)        # at dispatch time, for Lambda
```

All three `lock_for_*` calls are **first-write-wins** — an existing row is never overwritten, because auto-detect on follow-up short messages ("why?" / "继续") is unreliable. The first message decides all subsequent turns.

#### 4.9.5 Two paths for switching languages

**Explicit command** (keyword short-circuit, runs before LLM):
```
language       → show current language + usage hint
language zh    → switch to Chinese
language en    → switch to English
```
Both Feishu and Slack recognize `/language` and the bare `language` form, in case Slack's Slackbot intercepts `/` in DMs.

> ⚠️ `language auto` is **still accepted** (clears the user pref → next message goes through auto-detect), but **no longer advertised** — the customer mental model stays "send `language zh` or `language en`", and auto is hidden so a three-way choice doesn't confuse anyone.

**Natural-language switch** (`parse_language_switch_intent`): regex matches common phrasings, no LLM:

| Chinese hits | English hits |
|---|---|
| 切换到 / 改成 / 换成 / 请用 / 请说 / 设置为 + 英文 | switch to / reply in / use / speak / set language to + english |
| (same verb set) + 中文 | (same verb set) + chinese |

> A hit is equivalent to `language en` / `language zh` (goes through the same `set_user_pref` path) and clears any stale DM lock (otherwise the switch would look like "it didn't take"). **Inputs >200 chars pass through unmatched**, so a long technical question that happens to mention "english" is not falsely flagged.

#### 4.9.6 `set_user_pref` side effects

```python
set_user_pref(user_id, "zh"|"en"|"auto", *, platform="")
```

- `"zh"` / `"en"`: writes `locale#user#`, **and also** deletes `locale#dm#<platform>:<user_id>` — to prevent an old DM lock from overriding the freshly chosen preference
- `"auto"`: deletes `locale#user#` + deletes `locale#dm#<platform>:<user_id>` — otherwise auto would look broken because the DM lock is still doing the talking
- Any other value: returns False (caller surfaces an error to the user)

#### 4.9.7 Locale source for reports / progress cards

The Lambda side (report-handler / push-handler) does not have user_id in the inbound event, so it **cannot** rerun `resolve()`. Instead it calls `locale_resolver.get_for_incident(incident_id)` to read the incident lock — which the bot wrote at dispatch time. Lambda renders the card with this locale, so the report header, button text, and AWS-link region all line up with the user's preference in the IM channel.

Code: [core/i18n.py](../core/i18n.py), [core/locale_resolver.py](../core/locale_resolver.py), [scripts/lint_i18n.py](../scripts/lint_i18n.py)

---

### 4.10 AWS docs retrieval MCP integration

> **Design goal**: make chitchat / general_qa answers **stay close to the official AWS docs**, citing real links rather than relying on the LLM's training memory.

#### 4.10.1 Overall architecture

```
User asks "what's the difference between ALB and NLB"
   │
   ▼  bedrock_chat.respond(...) goes through Bedrock Tool Use
Bedrock conversational model (Kimi K3 by default)
   │  decides whether to call a tool autonomously
   ├── aws_docs_search(query)    ← MCP tool 1
   ├── aws_docs_read(url)         ← MCP tool 2
   │
   ▼  via the MCP HTTP wrapper, calls the hosted MCP server
knowledge-mcp.global.api.aws  (AWS Knowledge MCP, public)
   │
   ▼  returns structured markdown snippets
fed back to Bedrock for further reasoning
   │
   ▼  final Bedrock reply contains:
body text + 📚 sources block (each cited URL)
   + 🔧 MCP tools called (transparency)
   + By <model> (via Amazon Bedrock) footer
```

#### 4.10.2 Module boundaries

| Module | Responsibility |
|---|---|
| `core/aws_docs_mcp.py` | Exposes AWS Knowledge MCP to Bedrock's `tool_use` protocol: `get_tool_definitions()` / `dispatch_tool_call(name, args)` |
| `core/mcp_http_client.py` | Generic streamable-HTTP MCP client (JSON-RPC 2.0 over POST + SSE), shared by `aws_docs_mcp` and the three sidecar wrappers |
| `core/aws_pricing_mcp.py` | (optional) Pricing-related tool definitions, wired via a sidecar to `awslabs/aws-pricing-mcp-server` running locally in the customer's account |
| `sidecars/aws-pricing-mcp/` | ⚠️ **Retired** (with `BotStack` / M2, 2026-09-03): wraps the awslabs official MCP server as streamable-http, runs in an ECS task as a sidecar (127.0.0.1:8001) |

> **About cost / pricing / WA MCP** (current state):
>
> ⚠️ **Since 2026-09-03 (M2) all three sidecars are unavailable on the IM side** — they
> only ever existed as Fargate sidecar containers inside `BotStack`, and `BotStack` is
> retired. The IM Lambda path explicitly pins
> `AWS_MCP_PRICING_ENABLED=false` / `AWS_MCP_COST_ENABLED=false`
> (`infra/lib/constructs/im-core.ts`), because **there is no sidecar to connect to**.
> The two "default on" values inside `core/bedrock_chat._sidecar_enabled()` therefore
> never take effect in production — they are kept for the long-connection rollback path
> and for running a sidecar by hand locally.
>
> History (the 2026-06-10 state): Pricing MCP shipped with `BotStack` by default;
> Cost MCP was briefly retired on 2026-05-30 and re-enabled by default on 06-10;
> WA MCP (`sidecars/aws-wa-mcp/`) was always disabled by default.
>
> Web Chat's price / cost capabilities are **unaffected** — they use the official awslabs
> cost+pricing MCP over in-process stdio, unrelated to the sidecars (see §2.4).
>
> See §4.10 + `core/aws_pricing_mcp.py` / `core/aws_cost_mcp.py` / `core/bedrock_chat._sidecar_enabled()` for details.

#### 4.10.3 Safety guards

- **5-second hard timeout**: if MCP is slow, bedrock proceeds without it; nothing hangs
- **Up to 5 hits / 600 chars per hit**: prevents prompt-context blow-up
- **URL host allowlist**: any AWS console URLs in the reply must be on a known host like `console.aws.amazon.com` — prevents the LLM from baking in wrong-region links / phishing links
- **Read-only**: MCP only exposes search / read tools; Bedrock has no way to reach a "create EC2"-style mutating tool — guarded both by the system prompt and the tool allowlist

#### 4.10.4 Switch `AwsMcpMode`

The environment variable `AWS_MCP_MODE`, read only by `core/bedrock_chat.py` (so it only affects the rollback path's long-connection apps). ⚠️ It is **not** a deploy parameter and has no CDK context key: `infra/lib/bot-stack.ts` and `infra/lib/constructs/im-core.ts` both hard-code it to `docs_only`; when it is unset, the code defaults to `disabled`:

| Value | Meaning |
|---|---|
| `disabled` | Never call MCP; answer only from Bedrock training data (2026-01 cutoff) |
| `docs_only` (hard-coded in both stacks ✅) | Enables AWS docs / blogs / re:Post retrieval |

> An earlier `account_resources` tier (Tier-2, calling resources via boto3 ReadOnly) was **retired on 2026-05-30** — the semantic ambiguity of account-level queries (which regions / which services) is hard to handle well in single-question answers; such requests should now go through the `investigate` path so DevOps Agent can investigate fully.

#### 4.10.5 Test coverage

`scripts/test_aws_docs_mcp.py` runs 62 cases:

- Search hits a correct host (allowlist gatekeeping)
- Read parsing respects field length limits
- Timeout simulation → bedrock still produces a reply (not blocked by MCP)
- Multi-tool chaining (search → read → quote) across multi-turn toolUse

Code: [core/aws_docs_mcp.py](../core/aws_docs_mcp.py), [core/mcp_http_client.py](../core/mcp_http_client.py), [sidecars/aws-pricing-mcp/](../sidecars/aws-pricing-mcp/)

---
## 5. Security Design

### 5.1 IAM Least Privilege

**The IM Lambda execution role** (one role shared by the ingress / worker / progress functions, defined in `infra/lib/constructs/im-core.ts`, which both deployment paths use; before M2 its counterpart was the bot ECS task role — this one is wider on `aidevops`, because starting investigations / direct chat now use its own credentials) can only call:

```
✅ dynamodb:GetItem / BatchGetItem / Query / Scan / PutItem / UpdateItem /
   DeleteItem / BatchWriteItem / ConditionCheckItem / DescribeTable
                                            (only on this project's metrics / config / conversations tables)
✅ bedrock:InvokeModel / InvokeModelWithResponseStream, bedrock-mantle:CreateInference
                                            (case classification / analysis and other small internal tasks;
                                             model from SSM /notiops/agent/model_id)
✅ bedrock-agentcore:InvokeAgentRuntime     (the /agent notiops path; only this account's runtimes)
✅ aidevops:CreateBacklogTask / GetBacklogTask / ListJournalRecords / ListRecommendations /
   CreateChat / SendMessage / ListPendingMessages (only this account's agent spaces) + ListAgentSpaces
✅ sts:AssumeRole                           (only notiops-agent-trigger-* and the member accounts'
                                             collection role notiops-idle-detection-role*)
✅ support:CreateCase / DescribeCases / DescribeCommunications / AddCommunicationToCase /
   ResolveCase / DescribeServices / DescribeSeverityLevels / DescribeTrustedAdvisorChecks
                                            (case management; the Support API has no resource-level
                                             permissions, so the resource must be *)
✅ s3:GetObject / PutObject                 (only the skills/ / mcp-snapshots/ / reports/ prefixes of
                                             this project's data bucket) + s3:ListBucket (skills/ only)
✅ ssm:GetParameter                          (only /notiops/*)
✅ secretsmanager:GetSecretValue            (only this project's own credential secrets: the IM
                                             credential secrets, notiops/bedrock-api-key, etc.)
✅ lambda:InvokeFunction                     (only the installed IM platforms' worker functions, for the
                                             ingress → worker async hand-off; the role is shared, so any
                                             function using it can invoke them)
✅ AWS managed policy AWSLambdaBasicExecutionRole (writes its own CloudWatch logs)
   On the one-click deployment (Option A) the DevOps callback function uses this role too, so it also gets:
   s3:GetObject / PutObject (investigations/ prefix only) + sqs:SendMessage (the callback DLQ only)

❌ No write permission at all on the customer's infrastructure (EC2 / RDS / IAM / Lambda / KMS / the customer's own S3 buckets, ...)
```

**Backend Lambda role** (`NotiOpsBackendStack`'s shared execution role `notiops-lambda-execution-role`, used by the DevOps callback / push-handler / inspection / cost analyzer / daily notifier, among others): read-only APIs on the customer account (CloudWatch metrics, RDS / ElastiCache describe calls, Trusted Advisor check results, Cost Explorer) + `sts:AssumeRole` (only `notiops-idle-detection-role*` and `notiops-agent-trigger-*`) + `bedrock:InvokeModel` + DevOps Agent (journal reads; inspection verdicts additionally get `CreateBacklogTask` and friends) + read/write on this project's own resources (DDB tables, SNS topic, SQS queue, this project's secrets and SSM parameters, `events:PutEvents` to its own event bus; the data bucket is granted per function) + `lambda:InvokeFunction`. Note that the resource of that last one is `function:*` in this account and Region — wider than the few functions it actually calls, so technically it also covers functions in the account that are not NotiOps's. Apart from that it has no permission to change the customer's infrastructure, and no permission to change EventBridge rules such as `events:PutRule` (an earlier version of this section said so; the code never had it).

Design principle: even if the bot is fully compromised (IM token leaked + prompt injection + code vulnerability), the maximum blast radius is limited to the IM side — **it cannot directly modify the cloud environment**; the only things it can write are this project's own resources and Support cases (see §5.3).

### 5.2 Webhook HMAC Signing

> ⚠️ This applies only to the legacy channel of §4.3 (the rollback path's long-connection apps and `push_handler`). Production starts investigations through the DevOps Agent control-plane API (IAM + SigV4) and never comes through here; neither deployment path creates this webhook secret, and no automatic rotation is configured for it.

- The secret lives in Secrets Manager (pointed to by `WEBHOOK_SECRET_ARN`)
- HMAC-SHA256 over `{timestamp}:{body}`, base64-encoded
- Headers: `x-amzn-event-timestamp` + `x-amzn-event-signature` (AWS standard)
- The DevOps Agent side verifies the signature and rejects forgeries

### 5.3 Zero-Change Defense: One Hard Boundary Plus Defense in Depth per Entry Point

The hard boundary is **IAM** (§5.1): whichever entry point is in play, the
customer account is reached through a role that is read-only on the customer's infrastructure, so
a call that changes a resource simply has no permission. On the conversation / investigation path,
the one write grant that touches anything of the customer's own is for AWS Support cases
(create / reply / resolve): the IM execution role, the BFF role, and the member accounts'
collection role (template parameter `EnableSupportCaseWrite`, `true` by default, can be set to
`false`) carry `support:CreateCase` / `AddCommunicationToCase` / `ResolveCase`, and they run only
after the user confirms a preview (last row of the table below).

⚠️ This does **not** mean these roles can write nothing else. The write permissions below act on
NotiOps's own resources, and an audit has to look at them too:

- **Both execution roles** (the IM execution role and the BFF role) can read and write this
  project's own DDB tables and data-bucket prefixes, and use their own credentials to start
  DevOps Agent investigations and chats in this account's Agent Space (`CreateBacklogTask` /
  `CreateChat` / `SendMessage`, see §5.1).
- **The BFF role** additionally holds a set of write permissions that are used only when someone
  explicitly acts in the console (all gated by capabilities; skill publishing lives under
  "More → Skills", the rest under "More → Admin"): in multi-account mode, adding / removing
  instances of the two member StackSets (`notiops-member-onboarding` / `notiops-member-devops-agent`)
  — which creates / deletes NotiOps's own resources in member accounts (IAM roles, Agent Spaces and
  associations, event-forwarding rules and so on; see `infra/member-account-onboarding.yaml` /
  `infra/member-devops-agent.yaml`); associating sources with this account's Agent Space
  (`AssociateService`, paired with an `iam:PassRole` whose resource is this account's `role/*` and
  whose condition only allows passing to `aidevops.amazonaws.com`) and skill assets (`CreateAsset` /
  `UpdateAsset` / `DeleteAsset`); users and groups in this deployment's Cognito user pool; and
  read / write on this project's own credential secrets such as the IM ones (the first save may
  create them). The
  full grant list is in `infra/lib/constructs/web-chat-core.ts`.

On top of that boundary sits defense in depth — and **the layers differ between the two entry
points**, so do not read them as one single scheme:

| Layer | Web console | IM (after M2 = Webhook + Lambda) |
|---|---|---|
| Tool / model-level read-only | `READ_OPERATIONS_ONLY=true` (official aws-api-mcp) + a curated read-only MCP allow list (FinOps / Investigation / RDS·CloudWatch inspection / Cases) | by default, a direct call to the **read-only agent** of DevOps Agent (0 tokens on the NotiOps side); after `/agent notiops`, the NotiOps agent — the same runtime as the web, with only a narrow tool set (docs lookup + the read-only `call_aws`, replaced by the read-only `aws_readonly` for cross-account), `READ_OPERATIONS_ONLY` as on the left |
| Command-level denylist | ✅ `is_denied_command()` — blocks `secretsmanager get-secret-value` / `ssm get-parameter --with-decryption` / `kms decrypt`, i.e. actions that are reads in themselves but should not be read | — on the default path; after `/agent notiops`, same as the left column (at the `call_aws` layer) |
| Read-only system prompt constraint | ✅ | owned by the DevOps Agent side by default; after `/agent notiops`, same as the left column |
| Inbound regex | — | ✅ `platforms/common/router.py::_STRONG_CHANGE_RE`, matching strong-mutation wording only (never widened to soft phrasing such as "改一下 / 调整") |
| Outbound audit | — | — |
| Mutating actions | creating / replying to / resolving a case only produces a **preview**, executed only after the user confirms | same as the left column (confirmed through the `case_flow` card) |

⚠️ **The "three-layer defense" of §4.2 (L1 inbound regex → L2 system prompt → L3 outbound
audit) is not the production story.** It is the implementation inside `core/bedrock_chat.py`,
and the only caller of `bedrock_chat.respond()` is the resident ECS app that retired together
with `BotStack`; after M2 it runs on the rollback path only. The historical "all 38
comprehensive case unit tests pass" refers to exactly those three layers — the tests are still
there, and what they cover is the rollback path.

⚠️ **Known gap (not done):** on the IM Webhook path, NotiOps calls a model of its own in the
conversations after `/agent notiops` (through the AgentCore runtime; guardrails in the table
above) and in two more places, both through `core/bot_llm.py`: case analysis `core/case_analyze.py`
(`platforms/feishu/caps.py` → `case_flow.start_analyze` → `case_analyze.analyze`) and the service
classification `core/case_classifier.py` that runs the moment the create-case form is submitted.
`bot_llm` has **no** outbound audit — `case_analyze.py`'s own docstring once claimed "L3 outbound
audit still runs (see `_audit_response`)", which is a stale statement (there is no
`_audit_response` anywhere in the repo; the only audit function,
`bedrock_chat._audit_response_for_change`, is called from `bedrock_chat.respond()` and nowhere
else); that docstring was corrected in place on 2026-09-03. Adding that audit means wiring it
into `bot_llm`. The risk is bounded: the output of these two is a case summary / a service
classification rather than runnable commands, and the hard boundary (IAM) holds as
before — but "the docs claim it exists while the code does not" has to go, hence this note.

### 5.4 Data Retention and Privacy

| Data | Storage | Retention | Access Control |
|---|---|---|---|
| IM investigation report / trace HTML | S3 data bucket, `investigations/<task_id>/` | The objects themselves have **no** lifecycle rule and go away with the data bucket (Option B: deleting the stack deletes it; Option A keeps the data bucket by default and only empties it with `TeardownMode=DeleteEverything`) | Whoever holds the presigned URL can access it. Its nominal lifetime is 7 days (`PRESIGN_EXPIRY` defaults to 604800 seconds), but it is signed with the callback Lambda's execution-role credentials, which are temporary, and the link dies when they expire (temporary IAM role credentials last 12 hours at most) — long before 7 days; this prefix is not served through the reports CDN |
| Web reports / IM long-answer HTML | S3 data bucket, `reports/` | Deleted automatically by a 7-day lifecycle rule | Served through the reports CDN (CloudFront); the link is the credential |
| DDB event_id / incident_id / task_id routing rows | DynamoDB | 24-hour TTL (`support#` case context: 7 days) | Read/write by the IM execution role and the backend Lambda role |
| Push event dedup keys | DynamoDB | 5-minute TTL | Same as above |
| Bedrock invocation content | Not persisted | — | Subject to Bedrock standard compliance |
| OpenAI-compatible gateway call content (only when the gateway is the first model source) | Not persisted by NotiOps; retention by the gateway operator and its upstream providers is up to them | — | Subject to the gateway's own terms; conversations, tool results and background tasks (such as AWS Health event translation) are all sent to it |
| Gateway address and key (`notiops/litellm-config`) | Secrets Manager | Persistent ("Clear" writes an empty value; the old value stays as the previous version until the next write, so revoke the key on the gateway side to retire it) | Read / written by the BFF role (written when More → Admin → Models is saved; on Option A it is created on the first save, with the `project` / `auto-delete` tags); read-only for the AgentCore runtime role (both paths) and, on Option B, for the backend Lambda role (background tasks) |
| IM credential secrets | Secrets Manager | Persistent | Read by the IM execution role and the backend Lambdas that post cards; read / written by the BFF role (written when "More → Admin → IM Integration" is saved; the first save may create them); on Option B the backend Lambda role can also write the Feishu secret |

### 5.5 Cross-Platform Data Isolation

DDB rows carry a `platform` field, and all queries must filter by `platform` (preventing a Feishu chat_id from being mistakenly forwarded to a Slack channel). Push mode picks the sender based on the `PUSH_TARGET_PLATFORM` env var, so cross-platform calls are impossible at runtime.

---
## 6. Deployment

> This section does not duplicate the deployment step-by-step. The full guide is in [**DEPLOYMENT.en.md**](DEPLOYMENT.en.md) (中文版同名 [DEPLOYMENT.md](DEPLOYMENT.md)).

Quick orientation:

- **Single deploy entry point**: `./setup.sh` (interactive CDK deploy). The original `deploy.sh` / SAM workflow has been retired
- **Two CDK stacks, plus one more if you pick an IM platform**: `WebChatStack` (the primary surface: BFF Lambda + Function URL SSE + the `notiops-web-chat` table + the frontend (S3 + CloudFront) + Cognito Identity Pool; the agent is not in CDK — `scripts/deploy_agent.sh` deploys it to AgentCore Runtime separately, see §6.1) + `NotiOpsBackendStack` (shared backend Lambdas — including the Web Notifications inbox's `notiops-web-notif-handler` — + DDB + S3 + EventBridge) + `ImStack` (only created when an IM platform is selected: one API Gateway HTTP API + ingress/worker Lambda per platform). ~~`BotStack`~~ (VPC + ECS + ECR) was **retired on 2026-09-03 / M2 and is no longer deployed**
- **Credential flow**: `setup.sh` neither asks for nor writes IM credentials. Each platform's IM credential secret is created empty by `NotiOpsBackendStack`; after the deploy you fill it in under Web Chat "More → Admin → IM Integration" (saving writes it to Secrets Manager), or edit it in Secrets Manager directly. **Nothing persists locally on disk**; stacks and functions reference the secrets by name / ARN.
- **Multi-platform**: Feishu / Slack / DingTalk are picked interactively by `setup.sh`, multi-select.

For tuning / rollback / troubleshooting see the corresponding sections in DEPLOYMENT.md.

### 6.1 Web Chat deployment (independent of the IM side)

Web Chat has its own deployment chain (see §2.4):

- **Agent runtime**: `scripts/deploy_agent.sh` uses `agentcore deploy` (CodeZip) to deploy the Strands agent to Bedrock AgentCore Runtime, producing a **Runtime ARN**
- **CDK `WebChatStack`**: creates the DynamoDB single table `notiops-web-chat` + BFF Lambda `notiops-web-chat-bff` + Function URL (`AWS_IAM`); at deploy time it injects `-c agentRuntimeArn` (from the previous step)
- **Orchestration**: `setup.sh` chains `deploy_agent.sh` → CDK
- **Frontend `config.json`**: injects `chatApiBase` (BFF Function URL) + cognito config + `identityPoolId`

Key env vars (BFF / Agent):

| env | Purpose |
|---|---|
| `WEB_CHAT_TABLE` | Web Chat single table `notiops-web-chat` |
| `AGENT_RUNTIME_ARN` | AgentCore Runtime ARN |
| `SKILLS_BUCKET` | Skills S3 bucket (`skills/` prefix; Web only — IM's skill entry was retired on 2026-09-06) |
| `DEVOPS_AGENT_SPACE_ID` | DevOps Agent space |
| `REPORTS_CDN_DOMAIN` | investigation-report CloudFront domain |
| `CONFIG_TABLE` | `notiops-config` (reused) |
| `NOTIOPS_CROSS_ACCOUNT_ROLE` | name of the member accounts' collection role (`notiops-idle-detection-role`, with a `-<deployment account>` suffix in multi-account mode): read-only on infrastructure, plus three Support-case write actions when `EnableSupportCaseWrite=true` (the default) |
| `LOCKED_ACCOUNT_ID` | the deployment account that v1 cross-account access is locked to |

> ⚠️ In v1, **cross-account access is locked to the deployment account by default** (`LOCKED_ACCOUNT_ID`); the multi-account selector targets team sharing but still defaults to the deployment account.

---

## 7. Observability

### 7.1 Log Locations

> ⚠️ **The table below gives the Option B (`./setup.sh`) names. Under Option A (one-click),
> only the stager's log group name matches** — every other group is CloudFormation-generated
> (`<stack-name>-FeishuIngressLogs<hash>-<random>`, without even the `/aws/lambda/` prefix).
> Option A leaves them unnamed on purpose: hard-coding `/aws/lambda/<function>` collides with
> the group the Lambda service creates itself, and `NAME_CONFLICT_VALIDATION` fails the whole
> stack within 9 seconds (see `explicitLogGroupNames` in `infra/lib/constructs/im-core.ts`).
> How to resolve the real names under Option A:
> [IM_WEBHOOK_SETUP.en.md §1.5](IM_WEBHOOK_SETUP.en.md#15-verify). The **function** names are
> derivable on both paths (Option A just adds a `<stack-name>-` prefix).

| Component | CloudWatch Log Group (naming pattern) | Notes |
|---|---|---|
| Feishu ingress | `/aws/lambda/notiops-im-ingress-feishu` | signature check + async hand-off (de-dup happens in the worker; **start here when messages don't arrive**) |
| Feishu worker | `/aws/lambda/notiops-im-worker-feishu` | actual message / card-callback handling |
| Slack ingress | `/aws/lambda/notiops-im-ingress-slack` | same (Events / Interactivity / Slash all land here) |
| Slack worker | `/aws/lambda/notiops-im-worker-slack` | actual message / interaction handling |
| DingTalk ingress | `/aws/lambda/notiops-im-ingress-dingtalk` | same (DingTalk does not validate the callback URL when saving it, so **start here when the bot stays silent**: no incoming requests = the message-receiving mode is still Stream Mode and must be switched to HTTP Mode) |
| DingTalk worker | `/aws/lambda/notiops-im-worker-dingtalk` | actual message handling (in-chat replies use the inbound payload's `sessionWebhook`) |
| IM progress poller | `/aws/lambda/notiops-im-progress` | investigation progress-card refresh |
| Feishu / Slack bot (rollback path) | `/ecs/<bot-stack>-{feishu,slack}-bot-*` | long-connection / Socket Mode containers; traffic only after a rollback |
| DevOps Callback | `/aws/lambda/notiops-devops-callback` | investigation result callback |
| Lambda4 Notifier | `/aws/lambda/notiops-notifier` | daily digest (resource inspection / cost anomalies / the last 24h of investigations; Feishu only) |
| Resource inspection | `/aws/lambda/notiops-inspection-{scheduler,executor,reconciler,push}` | scheduling / execution / reconciliation / push (the former `notiops-health-checker` was retired on 2026-09-04) |
| Push handler | `/aws/lambda/notiops-push-handler` | proactive-observation push (5 rules, off by default; the chain is not wired up today, see §4.6) |
| Cost Analyzer | `/aws/lambda/notiops-cost-analyzer` | cost-anomaly detection |

> Actual log-group names: query via `aws logs describe-log-groups` (CDK adds a hash suffix to ECS log groups; Lambda log groups use stable names).

### 7.2 Key Structured Logs

The key log lines of production webhook IM (since M2), all in `notiops-im-worker-<platform>`:

```
worker: chat oc_xxx not in allowlist                          # not on the group allowlist (Slack says channel, DingTalk says conversation)
worker: duplicate event <event_id> — skipped                  # a platform retry stopped by idempotent de-dup
router: refused change-like request platform=feishu kind=chat # strong mutation wording / prompt injection stopped by the second gate
```

Push (`/aws/lambda/notiops-push-handler`): the current release injects no target chat, so once a rule is enabled each event leaves only this line (see §4.6.4):

```
Push disabled (no chat_id or webhook URL); ignoring event (platform=feishu)
```

Lines such as `Received push event source=... detail-type=...` and `Duplicate push event within window; key=...` only appear once the chain is wired up.

The three blocks below are **rollback-path** logs (the long-connection apps and the ECS daemon retired together with `BotStack`); production never emits them:

Intent classification (one line per @bot):

```
intent_classify: command=investigate text_len=11 is_change=False
```

Change-request interception:

```
bedrock_chat: rejected change-request via inbound regex (command=chitchat, mode=enabled)
bedrock_chat: outbound audit rejected response (command=..., ...)
```

Progress polling:

```
progress tick: incident=feishu-xxx tick=3 elapsed=60s all_records=12 tool_use=4 type_counts={'message': 8, 'utilization': 4}
progress tick: extracted 5 recent_tools, 4 tool_calls, thinking=yes
```

### 7.3 Key Metrics (CloudWatch metric filters TBD)

| Metric | Purpose |
|---|---|
| `chitchat_classified_total` | chitchat classification frequency |
| `investigate_classified_total` | investigate classification frequency |
| `change_request_rejected_total{stage=inbound\|outbound}` | change-request rejection count (by inbound / outbound) |
| `bedrock_invoke_failed_total` | Bedrock invocation failures |
| `progress_tick_count` | progress polling frequency |

---

## 8. Extending to a New Platform

Adding a new IM platform (Teams / WeCom / any platform that supports bots) takes only three things, and **`core/` is not touched at all**.

> **This section only covers adding a supplementary IM platform; the primary Web Chat surface is a separate integration surface** (see §2.4): it is not an IM platform adapter but a browser-based agentic assistant, with its own AgentCore Runtime + BFF Function URL SSE + React frontend + Cognito/SigV4 auth. It shares some backend constraints and storage with the IM side (e.g. the `reports/` prefix of the shared data bucket, the model catalogue, the read-only defense philosophy), but does not reuse this section's `core/` + IM adapter layer (ingress/worker Lambda) or the sender contract.

### 8.1 Three-Step Guide

#### Step 1: Add the Platform Adapter

Three files under `platforms/<name>/`:

- `lambda_ingress.py` — the webhook entry: signature check / decryption / URL challenge, an immediate ACK, then an `InvocationType='Event'` hand-off to the worker
- `lambda_worker.py` — group allowlist → idempotent de-dup (`ddb_state.put_new_event`) → normalize the message into an `ImMessage` and hand it to `platforms/common/router.py::dispatch()`
- `caps.py` — implements `Caps` from `platforms/common/im_types.py` (ten capabilities + transport; every method sends its own reply)

Use `platforms/feishu/`, `platforms/slack/` and `platforms/dingtalk/` as references — they have symmetric structure. A long-connection process like `platforms/<name>/app/main.py` (calling `core.bedrock_intent.analyze_intent` on each message) is the pre-M2 recipe; do not copy it for a new platform.

#### Step 2: Add a Sender Module

`shared/report_delivery/<name>_sender.py`, implementing the four public functions (signatures fixed):

```python
def is_configured() -> bool: ...                         # check that env vars are set
def send_live_console_link(chat_id, root_message_id,
                            agent_space_id, execution_id,
                            incident_id, task_id, intent_summary) -> dict: ...
def update_live_card(message_ref: dict, ir) -> None: ... # ⚠️ rollback path only (progress_poller)
def send_report(chat_id, root_message_id, status, priority,
                detail_type, task_id, report_url, trace_url,
                summary_md, incident_id, linked_case_display_id, next_steps) -> None: ...
def send_push_headsup(chat_id: str, event: dict) -> None: ...
```

Refer to `shared/report_delivery/feishu_sender.py` and `shared/report_delivery/slack_sender.py` — they have symmetric structure.

#### Step 3: Add the CDK Service Definition

`platforms/<name>/template.yaml` is retired — all platform stacks now live in CDK. ⚠️ **After 2026-09-03 (M2) a new platform goes webhook + Lambda; do not copy the Fargate recipe.** Add a set in [`infra/lib/constructs/im-core.ts`](../infra/lib/constructs/im-core.ts) following the pattern used by Feishu / Slack:

- one `createIngressHttpApi(...)` (`$default` catch-all, unauthenticated — auth is the platform signature)
- an `ingress` Lambda (2048 MB / 20 s, `reservedConcurrentExecutions=10`): signature check + `InvocationType='Event'` hand-off to the worker + reaction ack (idempotent de-dup happens in the worker). ⚠️ Both numbers are set by **cold start** — do not lower them: 512 MB and 1024 MB both hit the 10-second limit of the Lambda INIT phase in measurements, recorded in the comment on the Feishu ingress in `im-core.ts`
- a `worker` Lambda (1024 MB / 900 s): normalize into `ImMessage` → `platforms.common.router.dispatch` → the new platform's `Caps` implementation
- both functions share the dependency Layer built by `scripts/build_im_layer.sh` (**no container build needed**)
- execution role: the new functions use the same shared `imRole` (see §5.1); its `secretsmanager:GetSecretValue` statement is narrowed by secret name, so add the new platform's secret name there, and grant the ingress → worker invoke by function name with `grantInvokeWorkerByName`
- a new `notiops/im-bot-<name>` Secret (`NotiOpsBackendStack` creates it empty; fill it in after deploy), and add that name to `imBotSecretNames` in `infra/lib/constructs/web-chat-core.ts` — the BFF reads and writes the credentials on the "IM Integration" page from that list, and a missing entry turns the whole page into a 500 (see the comment there)
- ⚠️ Do not set an `AWS_REGION` environment variable on a Lambda (reserved name, CFN rejects it outright; the Fargate era had no such limit)

No CFN templates anywhere — CDK synthesizes the CloudFormation under the hood.

The historical recipe (long connection / rollback path) is still readable in [`infra/lib/bot-stack.ts`](../infra/lib/bot-stack.ts): `new ecs.FargateTaskDefinition` (512 CPU / 1024 MB) + `ContainerImage.fromAsset("../", { file: "platforms/<name>/Dockerfile" })` + `new ecs.FargateService(...)` with `desiredCount: enabledPlatforms.includes("<name>") ? 1 : 0`.

### 8.2 Interface Contract

> ⚠️ **`ProgressCardIR` only lives on the rollback path.** In production (post-M2) the progress
> card is rendered directly by
> [`platforms/common/lambda_progress.py`](../platforms/common/lambda_progress.py), which carries
> its own `_RENDERERS` / `_UPDATERS` platform dispatch tables and never goes through
> `ProgressCardIR`. A new platform **must** add one row to each of those two tables (a missing
> row is logged as `unknown platform` and the row is dropped — never silently skipped);
> `update_live_card` + `ProgressCardIR` are only needed if you intend to use the Fargate
> rollback path.

The contract that `core/` exposes to senders (in [core/progress_card.py](../core/progress_card.py) `ProgressCardIR`):

```python
@dataclass
class ProgressCardIR:
    incident_id: str
    elapsed_seconds: int
    deep_link: str
    operator_home_url: str
    intent_summary: str = ""
    summary_md: str = ""
    recent_tools: list[str] = field(default_factory=list)
    latest_thinking: str = ""
    is_final: bool = False
    is_failed: bool = False
```

A new platform's sender just needs to render these fields into its own card schema. **Adding a new field requires updating senders on every platform** (documented in the IR docstring).

### 8.3 Effort Estimate

The Feishu / Slack / DingTalk adapter layers have symmetric structure (each is three files — ingress + worker + caps — about 1,200-1,700 lines, a good share of it comments) + a sender of about 500-1,500 lines. Adding a new platform should take **1-2 days** (after familiarizing with the target IM API).

---

## 9. Roadmap

Current progress:

| # | Feature | Status | Notes |
|---|---|---|---|
| 1 | Multi-turn context | ❌ Reverted (2026-05-27) | History prior caused chitchat misclassification, conflicted with #8 |
| 2 | Pre-dispatch enrichment | ⏳ Not started | Improves single-investigation quality; needs ReadOnly IAM design |
| 3 | next-step buttons | 🔴 Retired (2026-09-05) | Formerly Bedrock-generated dispatch / open_url; dropped to make the deep-investigation path 0 token — format contract in §4.5 |
| 4 | Proactive monitoring v1 | ✅ Implemented (2026-05-25) | 6 event sources + 5-minute dedup. Today: the 5 `notiops-push-*` rules are off by default (AWS Health moved to its own forwarder), and the push chain is not wired up in the current release, see §4.6 |
| 4' | Proactive monitoring v2 | ⏳ Not started | rollup storms / routing table / cross-account |
| 5 | Scheduled inspection cron | ✅ Partly implemented | Option B has resource inspection (high load / idle & cost for RDS / Aurora / ElastiCache, dispatched by a scheduler every 15 minutes according to "Thresholds & Schedule") and a daily cost-anomaly analysis; IAM / SG coverage has not started |
| 6 | Multi-LLM switching | ✅ Implemented (2026-06-05) | Selectable set = the models the catalogue (DynamoDB `llmcfg`, managed on the Admin "Models" page; `core/model_catalog.py` is its IM-side adapter) enables for IM + `core/llm_pref_resolver.py` per-chat preference + per-model `max_output_tokens`; `@bot model <alias>` flips at any time (e.g. `@bot model claude`), `@bot model list` shows the options, default Kimi K3 |
| 7 | Cross-investigation memory / FAQ library | ⏳ Long-term | OpenSearch / S3 Vectors |
| 8 | General conversation capability | ✅ Implemented (2026-05-27) | Three-layer defense (⚠️ rollback path only, see §5.3) + three-tier toggle + 17 / 23 / 38 case unit tests |
| 9 | Skill orchestration | 🔴 Retired on the IM side (2026-09-06) | Dropped for all three platforms at once (`_SKILLS_RE` / `Caps.skills` / the `"skills"` entry in `KINDS` are all gone from `core/nl_router.py`) — not a per-platform gap; skill selection + self-upload (authoring) remain fully available in Web Chat |
| 10 | Bilingual support (zh / en) | ✅ Implemented (2026-05-31) | Auto-detection + 4-layer locking + `language` command + natural-language switching; see §4.9 |
| 11 | AWS MCP (docs / pricing / cost) | ⚠️ docs only on the IM side (2026-09-03 / M2) | The Tier-1 hosted Knowledge MCP is still there; the Pricing/Cost/WA **sidecars retired with `BotStack`** and the IM Lambda pins them off (Web Chat uses in-process stdio MCP and is unaffected) |
| 12 | DingTalk platform support | ✅ Shipped (2026-09-08) | Available on both deploy paths (`setup.sh` option 3 / one-click `InstallOption=web+dingtalk`), on the same Lambda webhook shape as Feishu / Slack. Chat / dispatch / full case lifecycle (the bot replies with a plain-text template, the user copies the whole block back with edits, then answers "confirm") / push delivery (the push chain is not wired up in the current release, see §4.6) / markdown report writeback. Permanent platform differences (not phases): sent messages cannot be edited → progress is appended instead (still delivered); card buttons can only open URLs → no one-tap Next-step dispatch; proactive push supports a single sink only |

### 9.1 Short Term (this quarter)

- **#5 Wider inspection coverage** — extend the shipped resource inspection to IAM / SG and more, complementing push mode's passive wait.
- **#2 enrichment** — reduce agent clarification round-trips, improving single-investigation quality.
- **#4 v2** — rollup storm mode + routing table (different services push to different groups) + cross-account subscription.

### 9.2 Mid Term (next quarter)

- **#7 Cross-investigation memory** — match similar issues and reuse historical conclusions (saving the agent from redundant investigations).
- **#4 Proactive monitoring v2** — rollup storms / routing table / cross-account.
- **New platform expansion** — Teams / WeCom (DingTalk already shipped).

### 9.3 Vision (6+ months)

- Customer says one sentence in IM → DevOps Agent investigates + reuses historical experience + proactively suggests → forms a closed-loop SRE assistant.
- Cross-account / cross-organization subscription, with a central bot serving multiple workloads.

---

## 10. Appendix

### 10.1 File Structure

```
notiops/
├── core/                              # platform-agnostic shared code
│   ├── nl_router.py                   # ★ bilingual regex intent route (6 lanes, 0 token)
│   ├── devops_agent.py                # ★ dispatch (CreateBacklogTask) + stateless progress poll
│   ├── bedrock_intent.py              # intent classification (8 command classes + mode toggles)
│   ├── bedrock_chat.py                # general conversation + 3-layer defense (rollback path only) + model footer
│   ├── progress_card.py               # ⚠️ retired (M2): progress card IR + Bedrock summary
│   ├── progress_poller.py             # ⚠️ retired (M2): ECS daemon polling scheduler
│   ├── next_steps.py                  # post-report suggestion generation (URL allowlist; no production caller since 2026-09-05)
│   ├── case_management.py             # AWS Support case CRUD
│   ├── case_classifier.py             # service-code classification (~324 candidates)
│   ├── support_logic.py               # severity / language bilingual labels + idempotency
│   ├── push_event.py                  # normalizers for 10 event sources (shared by IM push and the Web Notifications inbox)
│   ├── webhook_dispatch.py            # HMAC signing + retrying dispatcher
│   ├── i18n.py                        # central translation table + locale detection + NL switching regex
│   ├── locale_resolver.py             # 7-layer priority resolver + 4-class lock rows
│   ├── aws_docs_mcp.py                # AWS Knowledge MCP tool definition (Bedrock tool_use)
│   ├── aws_pricing_mcp.py             # optional: Pricing MCP wrapper (sidecar; off on IM since M2)
│   ├── mcp_http_client.py             # generic streamable-HTTP MCP client
│   ├── dispatch_compose.py            # edit-mode composer for user_text (details + start point + logs)
│   ├── chat_history.py                # (kept for backward compat; feature reverted)
│   └── ddb_state.py                   # all DynamoDB reads/writes + idempotency
├── shared/                            # cross-cutting modules
│   ├── report_delivery/               # report delivery (cross-platform senders)
│   │   ├── report_handler.py          # EventBridge → report delivery
│   │   ├── push_handler.py            # EventBridge → proactive investigation dispatch
│   │   ├── feishu_sender.py           # Feishu-side rendering (report / live / push)
│   │   ├── slack_sender.py            # Slack-side rendering
│   │   ├── dingtalk_sender.py         # DingTalk-side rendering
│   │   ├── slack_mrkdwn.py            # markdown → Slack blocks conversion
│   │   ├── trace_template.py          # journal → trace.html rendering
│   │   └── html_template.py           # report HTML template
│   ├── devops_agent.py                # cross-account DevOps Agent invocation
│   ├── llm_provider.py                # LLM provider switching (Bedrock / LiteLLM)
│   └── account_scope.py               # single-account guardrail
├── devops_agent_callback/             # DevOps Agent investigation callback Lambda
├── phd_event_forwarder/               # AWS Health event translator/forwarder Lambda
├── lambda4_notifier/                  # daily ops digest (Feishu; sourced from the new inspection system)
├── lambda5_cost_analyzer/             # daily cost-anomaly analysis
├── lambda6_cur_finalizer/             # CUR/Athena integration finalizer (one-shot Scheduler)
├── lambda_inspection_scheduler/       # inspection scheduling (15-min tick → lock + SQS fan-out)
├── lambda_inspection_executor/        # inspection execution (SQS consumer + batched GetMetricData)
├── lambda_inspection_reconciler/      # inspection reconciliation (hourly: verdict terminal state + coverage gaps)
├── lambda_inspection_push/            # inspection result push (Rule every 15 min, window decided in code)
├── inspection/                        # inspection domain logic (pipeline / domain / adapters / skills)
├── security_digest/                   # security digest domain (read-only GuardDuty / Inspector pull from the delegated admin, digest, IM commands, ignore list)
├── lambda_security_digest/            # security digest Lambda (collect hourly / tick every 15 min / detect / send / preview)
├── agent/                             # hand-written reference skeleton (Strands), **not deployed**;
│                                      #   it has diverged from the one below (main.py: 438 vs 3,318 lines, measured 2026-10) —
│                                      #   read agent-build/ for what production actually runs
├── agent-build/                       # ★ source of the Web Chat agent that runs in production, plus
│   └── NotiOpsWebChat/                #   the AgentCore CLI scaffold: agentcore.json's codeLocation
│                                      #   points at app/NotiOpsWebChat/, and scripts/deploy_agent.sh
│                                      #   only ever cd's here to run `agentcore deploy`
├── bff/web-chat/                      # ★ Web Chat BFF (Node.js; Lambda Function URL, AWS_IAM + SSE)
│   └── preset-skills/                 # ★ 12 bundled preset skills (author = notiops-system)
├── frontend/chat-app/                 # ★ Web Chat frontend (React 19 + Vite, hand-written components)
├── config/                            # single source of truth for config (capabilities / LLM model catalog seed / EOL fallback table)
├── platforms/
│   ├── common/                        # adapter layer shared by all three platforms
│   │   ├── router.py                  # deterministic dispatch (0 token) + injection 2nd gate
│   │   ├── quick_ack.py               # 👀 reaction right after the question (never raises)
│   │   ├── live_card.py               # self-refreshing progress-card abstraction
│   │   ├── lambda_progress.py         # ★ notiops-im-progress entry (scans imtask# rows)
│   │   ├── long_answer.py             # overflow answers → HTML report (no truncation)
│   │   └── security_hook.py           # entry for security digest IM commands / card buttons (before the NL router; unmatched messages pass through)
│   ├── feishu/
│   │   ├── lambda_ingress.py          # ★ webhook entry: verify + de-dup + async hand-off
│   │   ├── lambda_worker.py           # ★ actual message / card-callback handling
│   │   ├── webhook_adapter.py         # event body → platform-agnostic handler args
│   │   ├── im_cards.py                # card construction
│   │   ├── app/                       # ⚠️ long-connection bot process (retired at M2, kept for rollback); feishu_utils /
│   │   │                              #   case_flow / support_flow and main.py's card callback are still reused by the webhook worker
│   │   │   ├── main.py                # lark-oapi long connection + card routing
│   │   │   ├── feishu_utils.py        # tenant_access_token caching
│   │   │   ├── progress_sender.py     # progress IR → Feishu v2 cards
│   │   │   ├── case_flow.py           # case Feishu UI layer
│   │   │   └── support_flow.py        # escalate-to-Support form card
│   │   └── Dockerfile
│   ├── slack/                         # symmetric structure
│   │   ├── lambda_ingress.py          # ★ Events / Interactivity / Slash share one entry
│   │   ├── lambda_worker.py           # ★
│   │   ├── im_blocks.py
│   │   ├── app/                       # ⚠️ retired (M2): Socket Mode bot process, kept as rollback; blocks / case_flow are still reused by the webhook caps
│   │   │   ├── main.py                # slack_bolt Socket Mode + routing
│   │   │   ├── blocks.py              # Block Kit factory methods
│   │   │   ├── progress_sender.py
│   │   │   ├── case_flow.py
│   │   │   └── support_flow.py
│   │   ├── Dockerfile
│   │   └── requirements.txt
│   └── dingtalk/                      # same Lambda webhook shape as Feishu / Slack
│       ├── lambda_ingress.py          # ★ webhook entry (console must be set to HTTP Mode)
│       ├── lambda_worker.py           # ★ message handling (in-chat reply via sessionWebhook)
│       ├── case_text.py               # plain-text case template + "confirm" parsing (0 token)
│       ├── append_progress.py         # appended progress (sent messages cannot be edited)
│       ├── app/                       # ⚠️ retired (M2): long-connection bot process, rollback only
│       ├── Dockerfile
│       └── requirements.txt
├── sidecars/                          # ⚠️ retired (M2): ECS sidecar images (MCP server wrappers)
│   ├── aws-pricing-mcp/               # awslabs/aws-pricing-mcp-server (in production)
│   ├── aws-cost-mcp/                  # enabled by default (re-enabled 2026-06-10)
│   └── aws-wa-mcp/                    # disabled by default, code retained
├── scripts/
│   ├── lint_i18n.py                   # i18n treadmill, enforced in CI
│   ├── i18n_baseline.txt              # registered CJK-literal exemptions (can only shrink; 147 entries as of 2026-10)
│   ├── install_hooks.sh               # pre-commit installer
│   └── test_aws_docs_mcp.py           # MCP unit tests
├── infra/                             # CDK infrastructure (TypeScript)
│   ├── bin/app.ts                     # CDK app entrypoint
│   ├── lib/notiops-backend-stack.ts   # shared backend stack
│   ├── lib/im-stack.ts                 # ImStack: IM webhooks (ingress / worker / progress Lambdas)
│   ├── lib/bot-stack.ts                # BotStack, retired at M2 (no longer instantiated; kept for source-level rollback)
│   └── lib/web-chat-stack.ts           # Web Chat (BFF + Function URL + frontend; the agent is deployed separately by scripts/deploy_agent.sh)
├── setup.sh                           # interactive deploy entry point
├── docs/                              # design documents (this directory)
│   ├── TECHNICAL_DESIGN.md            # zh
│   ├── TECHNICAL_DESIGN.en.md         # en (this file)
│   ├── DEPLOYMENT.md                  # detailed deployment manual (zh)
│   ├── DEPLOYMENT.en.md               # en
│   ├── USER_GUIDE.md                  # end-user usage guide (zh)
│   ├── USER_GUIDE.en.md               # en
│   ├── USER_GUIDE.html                # rendered user guide (AWS dark theme)
│   ├── USER_GUIDE.en.html
│   ├── PRODUCT_DOC.html               # product overview (rendered)
│   └── PRODUCT_DOC.en.html
└── CONTRIBUTING.md                    # development conventions / i18n rules
```

### 10.2 DDB Table Schema

The shared table `notiops-conversations` is created by `infra/lib/notiops-backend-stack.ts` (DeletionPolicy: Retain; for the one-click Option A's same-shaped table see §4.8.1). All state is classified by `lookup_key` prefix.

| Field | Type | Description |
|---|---|---|
| `lookup_key` | String (PK) | see prefix list |
| `platform` | String | feishu / slack / dingtalk |
| `chat_id` | String | IM platform chat_id / channel id |
| `event_id` | String | IM platform event id |
| `incident_id` | String | bot-generated cross-link id |
| `task_id` | String | DevOps Agent task id |
| `status` | String | received / awaiting_confirmation / dispatched / cancelled |
| `intent` | String | intent paraphrase produced by Bedrock |
| `raw_text` | String | user's original message (may be overridden by rewritten_text at dispatch; disabled after #1 was reverted) |
| `entries` | List | (used by chat_history; reverted) |
| `tick_count` | Number | progress polling counter |
| `last_polled_at` | Number | epoch timestamp |
| `last_summary_md` | String | progress narrative produced by Bedrock last tick |
| `support_case_id` | String | linked AWS Support case id |
| `ttl` | Number | epoch expiration (auto-cleanup by DDB TTL) |

See §4.8.2 for the detailed prefix list.

### 10.3 Full Configuration Reference

The full CDK context list (`ImStack` + `NotiOpsBackendStack`) lives in [DEPLOYMENT.en.md §11](DEPLOYMENT.en.md#11-full-cdk-context-reference). Not duplicated here.

⚠️ Since M2 (2026-09-03) progress polling is the `notiops-im-progress` **Lambda** (EventBridge, one tick a minute, scanning `imtask#` rows) and has **no tunable environment variables** — the cadence comes from the rule in `im-core.ts` plus constants inside the function.

The three variables below tune the **retired** resident ECS daemon (`core/progress_poller.py`, which scanned `progress#` rows) and only mean anything on the long-connection rollback path (injected via `environment:` in `bot-stack.ts`):

| Variable | Default | Meaning |
|---|---|---|
| `PROGRESS_SCAN_INTERVAL` | 10 | daemon DDB scan interval (seconds) |
| `PROGRESS_UPDATE_INTERVAL` | 20 | minimum chat_update interval (seconds) |
| `PROGRESS_MAX_RUNTIME` | 1500 | max single-poll duration (seconds) |

### 10.4 Test Coverage

| Test Suite | Count | Content | Validation Method |
|---|---|---|---|
| Fail-safe traps | **17** | 6 trap categories + real investigate / chitchat | inline unit-test script |
| Howto + change-request | **23** | 12 howto + 11 real changes | inline unit-test script |
| Inbound + outbound combined | **38** | inbound/outbound × {must-block, must-pass} | inline unit-test script |
| Markdown table normalize | **4** | aligned separator / missing separator row / already canonical / inline pipe | inline unit-test script |
| Chitchat short-circuit allowlist | **30+** | high-frequency greetings + must-pass investigate / qa | inline unit-test script |

Tests currently run as inline Python scripts (no pytest dependency); migration to a proper test framework is a future task.

### 10.5 Common Operational Commands

> Placeholders `<platform>` (`feishu` / `slack` / `dingtalk`) and `<conv-table>` resolve to real names (see
> [DEPLOYMENT.en.md §6](DEPLOYMENT.en.md#6-smoke-tests)). Since M2 (2026-09-03) there is **no ECS
> cluster or service** — the IM side is all Lambda, and the log-group names are the fixed
> `/aws/lambda/notiops-im-*`.

```bash
# === Live observation ===
aws logs tail /aws/lambda/notiops-im-ingress-<platform> --since 5m --follow  # nothing arrives / signature fails
aws logs tail /aws/lambda/notiops-im-worker-<platform> --since 5m --follow   # arrived but answered wrong
aws logs tail /aws/lambda/notiops-im-progress --since 5m --follow            # card stuck on "thinking"
aws logs tail /aws/lambda/notiops-devops-callback --since 5m --follow
aws logs tail /aws/lambda/notiops-notifier --since 5m --follow

# === Targeted queries (key log patterns) ===
aws logs tail /aws/lambda/notiops-im-worker-<platform> --since 1h --filter-pattern '"refused change-like request"'  # mutation wording / prompt injection stopped by the second gate
aws logs tail /aws/lambda/notiops-im-worker-<platform> --since 1h --filter-pattern '"not in allowlist"'             # conversations dropped by the group allowlist
aws logs tail /aws/lambda/notiops-im-progress --since 1h --filter-pattern "progress"                 # progress polling

# === Configuration changes ===
# The right way to change configuration is to re-run ./setup.sh: every deploy passes the full set of -c
# (ImStack reads four keys: enabledPlatforms / imAllowedChatIds / organizationId / agentRuntimeArn).
# Keys setup.sh does not pass (e.g. imAllowedChatIds, webNotif<Id>) go into the context block of
# infra/cdk.json, then re-run it. Do not hand-run cdk deploy on one stack with only one or two -c flags —
# every context you leave out silently switches its feature off. IM push sources are not context but EventBridge rules:
aws events enable-rule  --name notiops-push-<source>   # <source> = cloudwatchalarm / backupjob / guardduty / costanomaly / trustedadvisor
aws events disable-rule --name notiops-push-<source>   # the push chain is not wired up in the current release, see §4.6

# === Cycle the IM Lambda's execution environments (re-read the Secret) ===
# Lambda reads Secrets on cold start only; touching any environment variable forces new envs.
# ⚠️ update-function-configuration --environment **replaces the whole env map** —
#    get-function-configuration first and send the full set back. See DEPLOYMENT.en.md §8.3

# === Deploy the whole project ===
./setup.sh                  # full path (bootstrap → build → CDK deploy --all); a re-run only applies the diff

# === DDB state queries ===
aws dynamodb get-item --table-name <conv-table> \
  --key '{"lookup_key":{"S":"event#<event_id>"}}'
aws dynamodb scan --table-name <conv-table> \
  --filter-expression "begins_with(lookup_key, :p)" \
  --expression-attribute-values '{":p":{"S":"imtask#"}}'   # in-flight investigations post-M2 (was progress#)
```

---

## End of Document

**Feedback**: project repository / corresponding IM group
**Version**: v1.3 (2026-06-10)
