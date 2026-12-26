# FF/35 · 凭据存储升级到 OS 级保险箱（候选 C10）

> 状态：已完成并随 0.4.8 发布（2026-12-26）。优先级：未定。复杂度：中到高。前置：Windows 已通过真实 DPAPI 往返验证；macOS / Linux 经假 runner 验证。
> 来源：[FF/24 候选 C10](./24-open-items.md)。实施前行为：密钥 `dsh-ssh.key` 与密文 store 同目录，文件加密防「翻文件」不防「读目录」（默认模式仍为文件加密，OS 保险箱须用户显式启用）。

## 背景

当前 `SecretCodec` 用 AES-256-GCM 加密 `secrets` 段，随机 32 字节密钥写在 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.key`。密文和密钥在同一目录：拿到整份目录的人可以同时拿到两者。2026-12-24 因确认插件会分发给不可信网络用户，该条从「判定不做」重开为候选。

目标是把「密钥」放进操作系统保护的存储：Windows DPAPI、macOS Keychain、Linux libsecret。store 里的密文格式不变，迁移只移动密钥，不重写每条密文。

## 目标

用户显式启用后，把现有密钥迁入 OS 级存储，删除同目录密钥文件；解密使用 OS 存储的密钥。OS 存储不可用时保持/回退文件加密，不生成新密钥覆盖旧密钥。提供启用、禁用/迁回入口和状态展示。

## 关键设计决策

1. **只移动主密钥，不动密文格式。** 继续使用 `enc:v1:` 与 AES-256-GCM；OS 保险箱保存 32 字节主密钥。这样迁移不需要逐条重新加密，失败也不会破坏已有密文。
2. **不新增 npm 运行时依赖。** 优先使用系统自带能力：Windows PowerShell 的 DPAPI（`ProtectedData`，CurrentUser）、macOS `security`、Linux `secret-tool`（libsecret）。用适配器封装；平台命令不可用就报告不可用，不为了「能用」引入原生模块。这样仍保持唯一运行期依赖 `ssh2`。
3. **密钥不经过命令行参数和环境变量。** 传给 OS 工具的密钥只走 stdin 或 0600 临时文件，用完删除；不得出现在 argv、日志、诊断或错误消息里。实现前先验证各平台工具的安全输入方式。
4. **启用是显式动作，默认仍是文件加密。** 设置页/接口提供启用入口；启用时：读现有密钥文件 → 写入 OS 存储 → 读回校验 → 删除密钥文件 → 把状态记为 OS 保险箱。任一步失败都保留密钥文件并保持文件模式。
5. **OS 模式缺失密钥时 fail-closed。** 如果 store 已标记为 OS 模式、密文存在、但 OS 存储读不到密钥，返回明确错误，不生成新密钥、不清空 secrets、不静默切回文件模式。只有用户显式禁用并成功把密钥迁回文件后，才回到文件模式。
6. **禁用/迁回是反向动作。** 把密钥从 OS 存储写回 `dsh-ssh.key`（0600），校验可读后删除 OS 条目；失败则保留 OS 条目并报告，不留下两处不一致的「成功」。
7. **多进程迁移要串行。** 用现有文件锁包住「读密钥 → 写 OS → 校验 → 删文件 → 写状态」；另一个进程看到锁时等待，不能同时迁移或各自生成密钥。
8. **状态可观察但不泄密。** `/status` 只返回 `{ mode: 'file'|'os', backend, available }` 之类的信息；不返回密钥、密文或平台命令输出里的秘密。

## 复用

`src/hosts/store.js` 的 `keyPath`、`SecretCodec`、`PREFIX`、`workspaceDir`、`#withDocumentLock`；`src/core/file-lock.js` 的 `withFileLock`；`src/routes/` 的偏好/状态路由；`src/client/panel/panel.js` 的设置页；`src/core/diagnostics.js` 的脱敏。

## 改造

1. 新模块：`src/hosts/secret-vault.js`（或同域文件）定义统一接口 `available/get/set/delete`，实现 Windows DPAPI、macOS Keychain、Linux libsecret 三个适配器；不可用时返回明确状态。
2. `src/hosts/store.js`：`SecretCodec` 从「只读文件」改为「按模式取密钥」；增加迁移/迁回函数；状态存在 store 的独立段（例如 `credentials: { mode, backend }`），默认 `file`。
3. 路由与面板：`GET /status` 增加保险箱状态；`POST /credentials/vault`（或同类路由）接受 `enable` / `disable`；设置页显示当前模式、可用后端和两个动作，失败给出原因。
4. 测试：用假 vault 适配器覆盖启用、校验失败、删除失败、OS 模式缺密钥、迁回、并发迁移、密文可解密；平台适配器用命令替身验证 stdin 传递、argv 不含密钥、退出码处理。
5. 文档：`SECURITY.md` 的凭据保护；`docs/hosts.md` 的加密与密钥位置；`README.md` 配置/设置说明；`CHANGELOG.md`。

## 实施步骤

1. 定义 vault 接口和假适配器；先把 `SecretCodec` 改成可注入密钥来源，保持文件模式行为不变。
2. 实现启用/禁用迁移和状态；加并发锁与失败回滚测试。
3. 实现三个平台适配器；每个平台用替身命令测 argv/stdin；至少一个真实平台做手工验收。
4. 接入状态路由与设置页；确保错误信息不泄密。
5. 更新文档，跑全量检查，提交。

## 约束

- 不改变 `enc:v1:` 密文格式；不逐条重写 secrets。
- 不新增 npm 运行时依赖；使用系统工具或现有能力。
- 密钥不进入 argv、环境变量、日志、诊断或错误消息。
- OS 模式缺密钥时 fail-closed，不生成新密钥覆盖。
- 不自动迁移；必须由用户显式启用。
- 不把密钥或密文回传浏览器。

## 验收标准

- 默认文件模式行为不变；未启用时 `dsh-ssh.key` 仍在原位置。
- 启用成功后，密钥进入 OS 存储，原 `dsh-ssh.key` 被删除，旧密文仍能正常解密；重启后仍使用 OS 模式。
- OS 存储写入/读回/删除任一步失败时，密钥文件保留，模式仍为 file，错误说明失败点。
- OS 模式下密钥不可用时，读取/写入凭据失败并说明原因，不生成新密钥、不清空 secrets。
- 禁用成功后密钥回到 `dsh-ssh.key`（0600），OS 条目删除，文件模式可解密。
- 平台命令的 argv 和日志中不出现密钥；相关套件与 `npm run check` 全绿。

## 风险

- **平台工具差异**：DPAPI 是 Windows 专用；macOS `security` 可能有 UI 提示；Linux libsecret 依赖会话总线。适配器必须把「不可用」和「失败」分开报告。
- **密钥丢失**：OS 存储不可用且文件已删除时，密文无法解密。这是安全取舍；必须有明确错误和文档，不能悄悄生成新密钥。
- **迁移竞态**：多进程同时启用/禁用可能互相覆盖；锁必须覆盖整个迁移，状态写入也要在锁内。
- **备份/换机**：OS 保险箱密钥通常不随目录复制；用户换机后需要重新录入凭据。文档要写明。

## 明确不做

- 不做云端密钥同步或跨机共享保险箱。
- 不做逐条密文重新加密。
- 不做密码管理器 UI（只做启用/禁用/状态）。
- 不引入原生 npm 依赖或要求用户安装额外包。

## 附：关键位置（行号会漂，按函数名找）

- 加密：`src/hosts/store.js` 的 `SecretCodec`、`keyPath`、`PREFIX`、`workspaceDir`。
- 锁：`src/core/file-lock.js` 的 `withFileLock`。
- 新模块：`src/hosts/secret-vault.js`。
- 状态与面板：`src/routes/` 的状态/设置路由；`src/client/panel/panel.js`。

## 实施结果（2026-12-25）

- 已构建并通过验证，实现细节与取舍记录见 [implemented-notes.md](./implemented-notes.md#ff35-凭据主密钥迁入-os-保险箱2026-12-25已随-048-发布)；安全边界见 `SECURITY.md`「凭据怎么存」。
- 验证：`store-secrets` 146、`routes` 419、`panel-ctx` 19、`client-shape` 478、`client-deps` 196 全绿；Windows DPAPI 真实往返通过，macOS / Linux 仅经替身验证。
