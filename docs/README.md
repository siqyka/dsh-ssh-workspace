# dsh-ssh-workspace 文档

[根 README](../README.md) 面向「快速了解、安装、能力概览」；本目录存放展开的
专题文档。内容已从 README 迁移并对照源码展开，**数字与清单均按当前源码核对**
（路由 43 条、Agent 工具 11 个、冒烟套件 97 个）。如发现与实现不符之处，
以源码为准并欢迎修订。

## 目录

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [features_less.md](./features_less.md) | 功能说明：按能力域逐项说明插件提供什么，含参数语义、上限、降级与拒绝条件，外加「不做的」与「额外要求」 | 完成 |
| [features.md](./features.md) | 早期版本的功能长文，按修复顺序记录了每个能力背后的故障现场，内容与上一页重叠 | 待删 |
| [architecture_less.md](./architecture_less.md) | 架构：两个半边与加载方式、为什么必须打补丁、路径分类、三道写入围栏、命令执行与内建桥、运行模型、传输、客户端半边、已知边界 | 完成 |
| [architecture.md](./architecture.md) | 早期版本的架构长文，按修复顺序记录了大量故障现场，内容与上一页重叠 | 待删 |
| [protocol.md](./protocol.md) | `ssh://` 路径协议：语法、规范化、显示规则、`file:` URI、写入围栏与停用围栏 | 完成 |
| [protocol_less.md](./protocol_less.md) | 同上主题的精简版：拼写与解析、规范化、写入围栏、显示拼写、`file:` URI、本机 scheme 前缀与会话 cwd 的关系 | 完成 |
| [hosts_less.md](./hosts_less.md) | 主机配置与认证：两个来源与优先级、存储格式与校验、`~/.ssh/config` 回退（`Include` / `Match` / 精确块）、凭据加密、TOFU 主机密钥、面板三条命令语义与电源开关、`ProxyJump` / `agentForward` 支持面 | 完成 |
| [hosts.md](./hosts.md) | 同一主题的早期版本，内容已被上一页覆盖 | 待删 |
| [tools.md](./tools.md) | Agent 工具参考：11 个 `ssh_workspace_*` 工具（含 `ssh_workspace_reverse_forward`） | 完成 |
| [tools_less.md](./tools_less.md) | 同上主题的精简版：一览表 + 每工具的参数、返回字段、围栏与边界 | 完成 |
| [ui.md](./ui.md) | 界面指南：面板、添加工作区双入口、远程工作区标记、端口转发与持久会话区、文件引用设置 | 完成 |
| [ui_less.md](./ui_less.md) | 同上主题的精简版：四个 tab、对话框、文件树与文档预览、令牌契约 | 完成 |
| [development_less.md](./development_less.md) | 开发、调试与发布：源码结构、依赖解析、测试套件、检查与 CI、打包流程 | 完成 |
| [development.md](./development.md) | 早期版本的开发长文（含由 `scripts/doc-numbers.mjs` 生成、`npm run check:docs` 校验的规模数字），内容已并入上一页 | 待删 |
| [upstream-workarounds.md](./upstream-workarounds.md) | 上游临时补丁登记：宿主缺陷、一行修法、自动退役信号与删除步骤 | 完成 |
| [upstream-workarounds_less.md](./upstream-workarounds_less.md) | 同上主题的精简版：登记表、缺陷原文与缺陷表、探测判据、六态、删除步骤 | 完成 |
| [upstream-workaround-pattern.md](./upstream-workaround-pattern.md) | **上游补丁的退役模式**：可复用的方法——适用判定、七件套、封闭状态集的探测、可达的信号通道、四条反模式与成本边界 | 完成 |
| [upstream-workaround-pattern_less.md](./upstream-workaround-pattern_less.md) | 同上主题的精简版：七件套、三种对照、状态集、信号通道、反模式与本仓库现状 | 完成 |
| [troubleshooting.md](./troubleshooting.md) | 排查与常见问题：错误语义、停用围栏、连接问题、已知限制 | 完成 |
| [troubleshooting_less.md](./troubleshooting_less.md) | 同上主题的精简版：12 类症状各自的判据与处置 | 完成 |
| [manual-test-checklist.md](./manual-test-checklist.md) | **手动验收清单**：只列自动化测不到、必须真人在 GUI 里做的部分——15 组（前置环境 / 主机 / 工作区生命周期 / 文件读写围栏 / 编辑器 / 文件树 / 传输 / 执行与终端 / 转发 / 路径直通 / 远端技能 / 诊断 / 表现层 / issue #11 / 会话窗查看文件），每条注明为何必须手测 | 完成 |
| [manual-test-checklist_less.md](./manual-test-checklist_less.md) | 同上主题的精简版：15 组条目全保留，表格压缩为 `# / 操作 / 判定 / 手测` 四列 | 完成 |
| [FF/README.md](./FF/README.md) | **工作流索引**：01–13、15、20、22 已完成（22 的完成范围为阶段 0–2，M3 按触发条件另立）；14、19、21 为待实施任务书；16–18 已废弃并归入「判定不做」；保留 client chunk 宿主事实 | 完成 |
| [FX/README.md](./FX/README.md) | **问题任务书索引**：P1–P31 的问题总表（证据 + 处置 + 落点）；FX/01–03 已完成并删除任务书，FX/04–07 已于 2026-12-05 实施、2026-12-07 补齐测试并随 0.4.2 发布（97 套件 87 通过 / 0 失败），任务书已删除，实现记录见 [implemented-notes.md](./FX/implemented-notes.md) | 完成 |

状态取值：初稿 = 主要内容已成；完成 = 已校对；待实施 = 任务书已成、尚未动工（FF 14、19、21）；待删 = 已被替代、等删除。

## 阅读顺序

- **想确认某功能有没有** → [features_less.md](./features_less.md)
- **想用起来** → 根 README 的快速开始 → [ui_less.md](./ui_less.md) → [tools_less.md](./tools_less.md)
- **想改代码** → [architecture_less.md](./architecture_less.md) → [development_less.md](./development_less.md)
- **想规划下一步** → [FF/README.md](./FF/README.md)（09 只剩需真机的 R-11，其余判定与索引保留）
- **出问题了** → [troubleshooting_less.md](./troubleshooting_less.md)

有 `_less` 版的页优先读精简版：它保留判据、数值与边界，删掉的是「当初为什么这样做」的叙事。长文只在需要
故障现场与决策过程时回查。

## 写作约定

- 语言：简体中文；代码标识（文件、函数、字段、错误码）保留英文原文。
- 文件名：小写英文、连字符分词（如 `getting-started.md`），不加序号前缀。
- 结构：每页以「一句话定位」开头 → 概述 → 主题分节 → 「相关」链接。
- 引用：代码位置写 `lib/xxx.js:行号`；跨页引用一律相对链接。
- 图片：放在 `docs/assets/`，正文用 `./assets/<name>.png` 引用。
- 新增页面：写好后在本索引登记，并补进根 README 与 `README.en.md` 的文档索引。
- 精简版：长文旁边可另写 `<name>_less.md`，只留判据、数值、边界与失效后果，删掉叙事与试错过程；
  两页同属一份内容，改其一时另一页要跟。
