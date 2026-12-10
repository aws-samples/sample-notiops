"""安全日报（GuardDuty + Inspector 高危 findings）。

分层与 `inspection/` 相同：

```
security_digest/domain/     纯函数：严重级别、规范化、合并、分类、设置、状态码
security_digest/adapters/   AWS 与 DDB：会话、GuardDuty、Inspector、Organizations、存储
security_digest/collector.py 编排：拉取 → 规范化 → 合并 → 分类 → 写快照
security_digest/detect.py    委派管理员的识别与验证
```

运行时只读：对 GuardDuty / Inspector / Organizations 只调 List / Get / Describe，
不归档、不抑制、不改任何状态。唯一的写入对象是 NotiOps 自己的 `notiops-security` 表。

一期（M1）只有设置页、采集、快照和 Web 列表；日报（M2）和忽略清单（M3）
在同一套模型和表上接入，见 `adapters/keys.py` 里预留的前缀。
"""
