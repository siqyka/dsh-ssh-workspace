# dsh-ssh-workspace 文档

[根 README](../README.md) 面向「快速了解、安装、能力概览」；本目录存放展开的
专题文档。内容已从 README 迁移并对照源码展开，**数字与清单均按当前源码核对**
（路由 48 条、Agent 工具 11 个、冒烟套件 114 个）。如发现与实现不符之处，
以源码为准并欢迎修订。

## 目录

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [features.md](./features.md) | 功能说明：按能力域逐项说明插件提供什么，含参数语义、上限、降级与拒绝条件，外加「不做的」与「额外要求」 | 完成 |
| [architecture.md](./architecture.md) | 架构：两个半边与加载方式、为什么必须打补丁、路径分类、三道写入围栏、命令执行与内建桥、运行模型、传输、客户端半边、已知边界 | 完成 |
| [protocol.md](./protocol.md) | `ssh://` 路径协议：拼写与解析、规范化、写入围栏、显示拼写、`file:` URI、本机 scheme 前缀与会话 cwd 的关系 | 完成 |
| [hosts.md](./hosts.md) | 主机配置与认证：两个来源与优先级、存储格式与校验、`~/.ssh/config` 回退（`Include` / `Match` / 精确块）、凭据加密、TOFU 主机密钥、面板三条命令语义与电源开关、`ProxyJump` / `agentForward` 支持面 | 完成 |
| [tools.md](./tools.md) | Agent 工具参考：11 个 `ssh_workspace_*` 工具（含 `ssh_workspace_reverse_forward`）；一览表 + 每工具的参数、返回字段、围栏与边界 | 完成 |
| [ui.md](./ui.md) | 界面指南：四个 tab、对话框、文件树与多选、预览、令牌契约 | 完成 |
| [development.md](./development.md) | 开发、调试与发布：源码结构、依赖解析、测试套件、检查与 CI、打包流程 | 完成 |
| [upstream-workarounds.md](./upstream-workarounds.md) | 上游临时补丁登记：登记表、缺陷原文与缺陷表、探测判据、六态、删除步骤 | 完成 |
| [upstream-workaround-pattern.md](./upstream-workaround-pattern.md) | **上游补丁的退役模式**：可复用的方法——七件套、三种对照、状态集、信号通道、反模式与本仓库现状 | 完成 |
| [troubleshooting.md](./troubleshooting.md) | 排查与常见问题：12 类症状各自的判据与处置 | 完成 |
| [manual-test-checklist.md](./manual-test-checklist.md) | **手动验收清单**：15 组条目全保留（前置环境 / 主机 / 工作区生命周期 / 文件读写围栏 / 编辑器 / 文件树 / 传输 / 执行与终端 / 转发 / 路径直通 / 远端技能 / 诊断 / 表现层 / issue #11 / 会话窗查看文件），表格为 `# / 操作 / 判定 / 手测` 四列 | 完成 |
| [CHANGELOG_OLD.md](./CHANGELOG_OLD.md) | **旧版更新日志**：0.4.0 之前的版本变更（0.3.6 至 0.1.16）；0.4.0 及之后见根目录 [CHANGELOG.md](../CHANGELOG.md) | 完成 |
| [FF/README.md](./FF/README.md) | **工作流索引**：01–13、15、20、22、23、25 已完成（22 的完成范围为阶段 0–2，阶段 3 按触发条件另立，其中 3.2 已于 2026-12-18 核验为已满足，3.3 已随 FF/25 完成；23 的完成范围为立即修复 + 短期 + 中期 + Future F2–F5）；22、23、25 路线图与已完成任务书已删除；21 为待实施任务书；27–39 为候选功能任务书（已完成的文件名加 O 前缀保留并列入已完成表，其余未排期）；26 为未立项的多远端目录与跨根写授权修改计划；14、19 已判定不做；16–18 已废弃并归入「判定不做」；保留 client chunk 宿主事实 | 完成 |
| [FF/24-open-items.md](./FF/24-open-items.md) | **未做清单**：已排期待实施的任务书 21；触发条件未到的 Future 项（FF/22 阶段 3 的 3.1 与 3.4–3.5）；2026-12-21 对照得到的候选功能（其中 C4、C9、C10、C12、C3、C15 已实现（O28/O29/O34/O35/O36/O39），其余候选任务书未排期）；并单列「不是待办」避免误读 | 完成 |
| [FX/README.md](./FX/README.md) | **问题任务书索引**：P1–P48 的问题总表（证据 + 处置 + 落点）；FX/01–03 已完成并删除任务书，FX/04–07 已于 2026-12-05 实施、2026-12-07 补齐测试并随 0.4.2 发布（97 套件 87 通过 / 0 失败），任务书已删除；P32–P33 已于 2026-12-13 随 FX/08 修复；P34–P36、P38 已于 2026-12-22 实施（P37 不实施；任务书已删除），P39–P41 为 2026-12-21 修复并随未发布批次落地；FX/10、FX/12 已完成（任务书已删除）；FX/13（P45–P48 远端目录与文件打开延迟优化，含 [任务书](./FX/13-remote-open-latency-prompt.md)）阶段一已完成、阶段二待实施；实现记录见 [implemented-notes.md](./FX/implemented-notes.md) | 完成 |

状态取值：初稿 = 主要内容已成；完成 = 已校对；待实施 = 任务书已成、尚未动工（FF 21）；候选任务书 = 已成、未排期（FF 27–39）。

## 阅读顺序

- **想确认某功能有没有** → [features.md](./features.md)
- **想用起来** → 根 README 的快速开始 → [ui.md](./ui.md) → [tools.md](./tools.md)
- **想改代码** → [architecture.md](./architecture.md) → [development.md](./development.md)
- **想规划下一步** → [FF/README.md](./FF/README.md)（09 只剩需真机的 R-11，其余判定与索引保留）
- **出问题了** → [troubleshooting.md](./troubleshooting.md)

## 写作约定

- 语言：简体中文；代码标识（文件、函数、字段、错误码）保留英文原文。
- 文件名：小写英文、连字符分词（如 `getting-started.md`），不加序号前缀。
- 结构：每页以「一句话定位」开头 → 概述 → 主题分节 → 「相关」链接。
- 引用：代码位置写 `src/xxx.js:行号`；`lib/` 只用于生成产物与发布包路径；跨页引用一律相对链接。
- 图片：放在 `docs/assets/`，正文用 `./assets/<name>.png` 引用。
- 新增页面：写好后在本索引登记，并补进根 README 与 `README.en.md` 的文档索引。
