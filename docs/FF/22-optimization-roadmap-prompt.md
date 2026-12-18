# FF/22 · 工程优化与 Future Roadmap 任务书

> 状态：**已完成（当前范围：阶段 0–2）**，2026-12-05；阶段 3 保持 Future，只在触发条件出现时立项。优先级 **P1**。复杂度：高（分阶段）。前置：FX/04–FX/07。
> 方案与阶段划分见 [22-optimization-roadmap.md](./22-optimization-roadmap.md)；本页只定义执行顺序、交付物和门槛。

## 背景

审查确认的问题已经拆入 FX/04–07。FF/22 负责在这些修复之上收敛公共契约，避免同类缺陷随新功能再次出现。它不是一次性大改，而是按阶段推进的工程计划。

## 复用

- FX/01 的 `host-shapes.js` / `installSeam()`：宿主能力与安装前探测。
- FX/02 的 chunk 声明规范：新 worker、工具模块必须声明 `borrows/provides`。
- FF/15 的 `execStream`、packed/incremental/per-file：传输后端重构的基础。
- `lib/routes/local-bytes.js`、`lib/fs/remote-fs.js`：阶段 1 boundary 的现有实现。
- `lib/patch/patch-subprocess.js` 的 `StreamTail`：字节窗口参考实现。

## 实施步骤

当前进度（2026-12-05）：M0 已完成（FX/04–07）；M1 的 1.1–1.4 已落地；M2.1 公共锁/原子写、M2.2 transfer backend、M2.3 operation journal、M2.4 Markdown worker 均已完成。M3 保持需求触发。

### M0 · 正确性门槛

1. 完成 FX/04–07，不提前抽象。
2. 为每个已修问题保留至少一个故障注入或反向验证用例。
3. 在 CHANGELOG 中把安全/数据完整性问题放在功能之前。

**出门条件**：P0 问题全部有关闭证据；未验证项写入对应 FX 的实施记录。

### M1 · 契约收敛（1–2 周）

1. 新增 read/write boundary 前门，迁移所有现有路由。
2. 抽取 byte-window/stream counter，替换 shell 字符窗口。
3. 引入客户端 operation controller，替换全局节点身份。
4. 统一面板错误出口，区分 empty / error / stale。

**交付物**：边界模块、字节窗口模块、operation controller、相应 smoke 套件。

### M2 · 子系统重构（3–6 周）

1. Storage Transaction Service：统一锁、原子替换、冲突重试。
2. Transfer Backend：统一暂存、backup/restore、累计上限与 abort。
3. Operation Journal：定义 create/rename/replace 的未知结果语义。
4. Markdown Worker：解析移出主线程，失败可降级。

**交付物**：每个子系统一个纯逻辑模块、一个宿主适配层、一组故障注入测试。

### M3 · Future 触发项

只在出现下列证据时立项：

- 真实 Windows OpenSSH 主机需求 → Host Capability Adapters（原 FF/19 已判定不做，仅在触发条件出现时按本项立项）。
- HTML 预览无法安全隔离 → 评估独立 origin/sandbox worker（2026-12-18 核验：原生 sandbox iframe + CSP 已满足，不再触发）。
- 多进程审计频繁 → Append-only Audit。
- 真实性能测量显示瓶颈 → 缓存、预取或增量索引。
- 宿主升级导致接缝漂移 → 扩展插件契约测试。

## 测试策略

- **单元**：纯函数、状态机、字节偏移、策略判定。
- **边界**：路径越界、symlink/junction、恶意归档、锁超时、深嵌套 Markdown。
- **故障注入**：第二次 rename 失败、锁持有者崩溃、流中增长、worker 加载失败。
- **多进程**：密钥创建、HostStore 更新、CommandLog 合并。
- **浏览器**：取消下载、快速切换行、toast 生命周期、面板错误状态。
- **真机**：1000 文件传输、Windows OpenSSH、macOS/BSD 能力差异；未测项必须显式记录。

## 约束

- 每个新抽象至少有三个真实调用方，否则保持局部函数。
- 不引入构建链、数据库、系统钥匙串或远端沙箱。
- 不把「未验证」写成「通过」；SKIP 必须说明原因。
- 阶段 0 未完成前不启动 M2。

## 验收标准

- M1 后新增文件路由若绕过 boundary，静态检查或测试立即失败。
- M2 后三种传输模式共享同一套完整性与取消语义。
- 多进程存储在竞争下无丢失更新、无 fail-open。
- 客户端取消/重试/快速切换有确定性回归测试。
- 每阶段更新 `docs/architecture.md`、`docs/development.md`、`CHANGELOG.md` 与本路线图。

## 风险

- 跨阶段改动容易失去焦点；按 M0–M3 分别提交和验收。
- 真实宿主与浏览器环境不在本机时，只能交付静态实现与未验清单，不能假装完成真机验收。
- 过度工程风险高于功能缺失；未来项必须由需求或测量触发。
