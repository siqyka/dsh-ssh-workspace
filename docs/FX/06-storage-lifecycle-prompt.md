# FX/06 · 信任存储、并发写入与生命周期释放

> 状态：待实施。优先级 **P0**。复杂度：中高（约 3–5 天）。前置：FX/01（已实施）。对应审查问题：P22–P27。
> 本任务书处理「读不到却当成没有」「锁不到仍继续写」「资源创建与释放不对称」三类系统性问题。

## 背景

主机配置、known_hosts、密钥和命令审计都落在 `$DSH_HOME` 下，可能被多个插件进程同时访问。当前实现既有 fail-open 的读取语义，也有锁外预计算、锁超时后继续写、过期锁直接接管等做法。生命周期方面，engine 在插件激活时无条件创建，却挂在 fs seam 的 cleanup 上释放。

## 问题清单

### P22 · known_hosts 读取异常被当成「未记录」，探测连接可能向未固定主机发送密码

- 位置：`lib/hosts/hosts.js:702` 起（`knownHostKey`）、`lib/engine/engine.js:867–898`（`#makeHostKeyVerifier`）、`:916–925`（`#makeProbeHostKeyVerifier`）、`:945–955`（`probeDescriptor`）。
- 类型：安全 / Bug。
- 描述：`knownHostKey()` 捕获所有异常并返回 `undefined`；调用方无法区分 missing 与 unreadable。后者会进入 TOFU 分支并 `return true`。probe 使用真实连接配置，可能向未固定密钥主机发送密码认证。
- 触发条件：信任存储损坏、权限不足、磁盘错误，或用户探测一个尚未固定的主机。
- 影响：可能把中间人当作新主机信任，或泄露密码。
- 修复建议：返回三态结果 `{state:'missing'|'found'|'error', key?}` 或让读取异常显式抛出；`error` 必须 fail closed。probe 在未知密钥且需要密码认证时不得发送密码，要求先显式确认 TOFU 或仅做不认证的能力探测。

### P23 · 首次创建加密密钥存在跨进程竞态

- 位置：`lib/hosts/store.js:1574–1600`（`SecretCodec.#loadKey`）。
- 类型：Bug / 安全。
- 描述：随机生成 key 后直接 `writeFileSync`，没有 `wx` 或跨进程锁。
- 触发条件：两个进程同时首次读取同一密钥文件。
- 影响：后写者覆盖密钥，先前进程用旧 key 加密的数据可能无法解密；也可能读到半截文件。
- 修复建议：用排他创建 `wx`；得到 `EEXIST` 的进程读取并验证现有 key。读取、创建、校验全过程置于同一文件锁协议下，写完后再做一次读取校验。

### P24 · HostStore 文件锁超时后 fail-open，过期锁接管不安全

- 位置：`lib/hosts/store.js:139–177`（`withFileLock`）。
- 类型：Bug / 并发。
- 描述：非 `EEXIST` 错误和超过 `LOCK_WAIT_MS` 都直接继续执行；`LOCK_STALE_MS` 后直接删除旧锁，没有 owner token，旧持有者恢复后可能删除新锁。
- 触发条件：锁竞争超过 2 秒、进程崩溃留下锁、或多个进程同时判断锁过期。
- 影响：并发更新互相覆盖，甚至出现删除他人有效锁的竞态。
- 修复建议：所有写操作在拿不到锁时失败而不是继续；锁文件记录唯一 owner token，删除前验证 token。过期锁接管改用可验证的原子协议；无法安全接管时明确报错并保留锁文件。

### P25 · `update()` 在锁外完成 load/merge/validate/secretFor，锁内只重写预计算值

- 位置：`lib/hosts/store.js:645–677`（`update`）。
- 类型：Bug / 并发。
- 描述：两个进程基于同一旧文档计算 `updated` 和 `secret`，随后都在锁内写回，后写者覆盖先写者。
- 触发条件：多进程同时编辑同一 alias 或不同 alias。
- 影响：配置、密钥引用或 metadata 静默丢失。
- 修复建议：把 load、merge、validate、secret 编码放入锁内重新执行；锁只保护最短必要临界区。若编码昂贵，先在锁内重读并做版本号/CAS 校验，冲突则重试。

### P26 · 命令审计 `flush()` 整文件替换，多进程会丢失记录

- 位置：`lib/engine/command-log.js:139–163`（`CommandLog.flush`）。
- 类型：Bug / 并发。
- 描述：临时文件 + rename 只保证单进程内原子替换，没有跨进程锁或合并。
- 触发条件：两个插件进程共享 `$DSH_HOME/dsh-ssh-workspace` 并同时记录命令。
- 影响：后写入者覆盖其他进程的审计记录。
- 修复建议：短期使用与 HostStore 相同的跨进程锁，并在锁内读旧文件、按稳定 id/时间合并、再原子替换；中期可演进为 append-only JSONL（见 FF/22）。

### P27 · engine 释放依赖 fs seam，重连调度器 dispose 不取消 in-flight attempt

- 位置：`lib/index.js:272`（创建 engine）、`:542–558`（fs patch cleanup）；`lib/engine/reconnect.js:287–293`（`dispose`）。
- 类型：Bug / 生命周期。
- 描述：engine 无条件创建，但只有 fs seam 激活并进入 cleanup 时才 `dispose()`。重连调度器 dispose 只清定时器和 entries，不取消正在进行的 attempt promise。
- 触发条件：fs 服务缺席、fs patch 安装失败、插件热重载，或 dispose 时已有重连在飞。
- 影响：定时器、连接和回调在卸载后继续运行，可能写已释放状态。
- 修复建议：engine 创建后立即注册插件级 effect/disposer，与 fs seam 解耦；dispose 幂等。重连 dispose 增加 generation/abort，取消 in-flight attempt 并阻止回调重新入队。

## 复用

- `lib/core/seams.js`：现有 seam 安装/失败清理语义。
- `lib/hosts/store.js`：锁、文档校验、secret codec；先修正确性再谈性能。
- `lib/engine/reconnect.js`：现有退避、`isWanted`、`gave-up` 状态机。
- `lib/engine/command-log.js`：现有 ring、脱敏、字段上界与序列化。

## 改造

1. 把 known_hosts 读取改为三态 API，更新所有调用方与测试替身。
2. 为密钥文件创建实现排他创建 + 锁内校验。
3. 重写 `withFileLock`：fail closed、owner token、安全删除；先覆盖单进程，再补多进程用例。
4. 把 `update()` 的读-改-写移入锁内，或加入 CAS 重试。
5. `CommandLog.flush()` 加跨进程锁与合并规则，定义重复 id 的确定性处理。
6. 插件级统一注册 engine/disposers；重连调度器支持取消 in-flight attempt。

## 实施步骤

1. 单元测试模拟 known_hosts 读取抛错，断言不调用认证且连接失败。
2. 两个子进程同时首次创建密钥，断言最终只有一个有效 key，双方都能解密。
3. 多进程竞争 HostStore 锁与同一 alias 更新，断言无覆盖、无锁被误删。
4. 两个进程并发写命令审计，断言记录并集存在且无重复。
5. 在 fs 缺席、fs patch 失败、热重载、重连 in-flight 四种场景断言无残留 timer/handle。
6. 反向验证：把读取异常重新映射为 `undefined`、锁超时重新改为继续、移除 attempt abort，套件分别必须红。

## 约束

- TOFU 的「首次信任」语义可以保留，但不能与「存储读不到」混为一谈。
- 不在本轮引入系统钥匙串、远端数据库或新的凭据后端。
- 锁超时默认失败；不要用「最终一致」解释数据覆盖。
- 审计合并不得记录命令明文之外的秘密，不改变现有脱敏规则。

## 验收标准

- known_hosts unreadable 时连接 fail closed；probe 不会向未固定主机发送密码。
- 并发首次密钥创建只产生一个可解析 key，历史密文仍可解密。
- HostStore 与 CommandLog 在多进程竞争下不丢更新；锁不被非 owner 删除。
- 插件在 fs 缺席或 patch 失败时仍释放 engine；重连 dispose 后无新 attempt 入队。
- `npm run check` 全绿；更新 `docs/architecture.md` 的存储/生命周期说明与 `SECURITY.md`。

## 风险

- 跨进程锁在 Windows/POSIX 的原子语义不同，必须用真实子进程测试，不能只 mock。
- 严格 fail-closed 会让崩溃残留锁阻塞后续写；需要提供清晰的错误文案和受控恢复步骤。
- 审计合并规则会影响历史文件兼容；旧格式读取必须保留。
