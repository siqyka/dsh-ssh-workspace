import { homedir } from "node:os";
import { realpath as realpathOf } from "node:fs/promises";
import { SshWorkspaceEngine, CommandAudit } from "./engine/engine.js";
import { CommandLog, commandLogPath } from "./engine/command-log.js";
import { AUDIT_CAPACITY, AUDIT_DISK_BYTES_DEFAULT } from "./engine/audit-limits.js";
import { OperationJournal, operationJournalDir } from "./engine/operation-journal.js";
import { RemoteFileSystem } from "./fs/remote-fs.js";
import { buildPassthrough, hostReferencePathsInText } from "./fs/passthrough.js";
import { PassthroughSettings } from "./fs/passthrough.js";
import { ForwardManager, ReverseForwardManager, SavedForwardManager } from "./forward/forward.js";
import { installShellDiscovery, ShellManager, uninstallShellDiscovery } from "./surface/shell.js";
import { installRemoteFileSystem, uninstallRemoteFileSystem } from "./patch/patch-fs.js";
import { installRemoteSandbox, uninstallRemoteSandbox } from "./patch/patch-sandbox.js";
import { installWorkspaceFilesBridge, uninstallWorkspaceFilesBridge } from "./fs/workspace-files.js";
import { installRemoteShell, uninstallRemoteShell } from "./patch/patch-shell.js";
import { installRemoteSubprocess, uninstallRemoteSubprocess } from "./patch/patch-subprocess.js";
import { installRemotePtc, uninstallRemotePtc } from "./patch/patch-ptc.js";
import { installRemoteTerminal, uninstallRemoteTerminal } from "./patch/patch-terminal.js";
import { HostDisabler } from "./hosts/disable.js";
import { installBuiltinBridge, uninstallBuiltinBridge } from "./fs/fs-shim.js";
import { installProjectionRelaxation, uninstallProjectionRelaxation } from "./patch/patch-projection.js";
import { RemoteSkillsProvider } from "./surface/remote-skills.js";
import { formatRemotePath, isInsideAnyRemoteWorkspace, isRemotePath, parseRemotePath } from "./core/protocol.js";
import { extraRemoteRootsOf, installRemoteSessionDirectories, makeRemoteSessionDirectories, otherDirectoriesPromptText } from "./core/mode-gate.js";
import { installSeam as installSeamOn } from "./core/seams.js";
import { shapesOf } from "./core/host-shapes.js";
import { emptyOwnershipSnapshot, failureReason, makeIndexRebuilder, makeSessionHeaderReader, makeWorkspaceRepublisher, reclaimOwnership } from "./surface/ownership.js";
import { workspaceTools } from "./surface/tools.js";
import { makeRoutes } from "./routes/routes.js";
import { makeWorkspaceDomainLeaseReconciler, reconcileExtraDirLeases, syncEnvironmentRoots } from "./routes/workspaces.js";
import { KINDS } from "./core/diagnostics.js";
import { DEFAULT_LOCAL_TOOL_GROUPS, localToolEnabled } from "./core/tool-groups.js";
import { resolveAllowLan } from "./routes/kit.js";
import { requirePeer } from "./core/peers.js";
const name = "ssh-workspace";
const inject = ["tools"];
const REQUIRED_PACKAGES = Object.freeze([
  { id: "dependency:ssh2", specifier: "ssh2", kind: "dependency" },
  { id: "peer:@deepseek-ai/dsh-fs", specifier: "@deepseek-ai/dsh-fs", kind: "peer" },
  { id: "peer:@deepseek-ai/dsh-tools", specifier: "@deepseek-ai/dsh-tools", kind: "peer" },
  { id: "peer:@deepseek-ai/cordis", specifier: "@deepseek-ai/cordis", kind: "peer" },
  { id: "peer:@deepseek-ai/dsh", specifier: "@deepseek-ai/dsh", kind: "peer" }
]);
function probeDependencyFailures() {
  const failures = [];
  for (const entry of REQUIRED_PACKAGES) {
    try {
      requirePeer(entry.specifier, { kind: entry.kind, presence: true });
    } catch (error) {
      failures.push({
        id: entry.id,
        detail: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return failures;
}
const SECTION_ORDER = 155;
const HOST_REFERENCE_SCAN_LIMIT = 32;
const SSH_WORKSPACE_GUIDANCE = [
  "本机已安装 dsh-ssh-workspace 插件（远程工作区）：可把 SSH 主机上的目录作为 DSH 工作区。",
  "路径格式 `ssh://<主机别名>/<远端绝对路径>`（例 `ssh://myserver/home/user/project`）。",
  "该路径下 read / write / edit 经 SFTP 直接读写远端，无需同步；glob / grep 也在远端执行，返回远端路径（需远端安装 rg）。",
  "",
  "主机在「远程工作区」面板管理（~/.ssh/config 作只读回退）。主机发现、挂载/卸载/启用、状态、远端执行、持久 shell、文件传输、端口转发与反向转发均使用 `ssh_workspace_*` 工具，具体参数见各工具说明。",
  "",
  "远端工作区的关键限制：",
  "- 变更追踪（diff / 变更面板）依赖远端 git，未安装时自动关闭；文件树/预览刷新优先远端 inotifywait，缺失时自动轮询；大文件读取按块流式传输，写入采用暂存文件 + 原子替换。",
  "- 端口转发：`ssh_workspace_forward` 返回 `http://localhost:<port>`。远端应用可能校验 host/回调白名单（Vite `server.allowedHosts`、Next `allowedDevOrigins`、OAuth redirect URI 等），须放行 localhost。已存映射断线后可重开，临时隧道随连接关闭。",
  "- 会话为 `ssh://` 时，pwsh / bash 的 workdir 在远端，按 POSIX shell 语义执行；请写远端命令（如 ls / cat / grep），不要用 PowerShell 语法。workdir 传附加目录的裸 POSIX 绝对路径（如 `/srv/other`）也归会话主机执行，本机直通前缀除外；含 Windows 反斜杠的拼写（如 `ssh://box/ws\\sub`）会自动归一为 `/`。",
  "- 远端命令不受本机文件沙箱约束，以远端登录用户权限运行；`sandbox_permissions` 不适用。",
  "- `read-only` 会话会拒绝所有远端写入与命令执行（write/edit、transfer 上传、exec、shell、远端 workdir 的 bash/pwsh、远端终端等均返回说明；已开的远端终端切换后也会停止接受输入，仅控制字节（SIGINT、关闭）例外）。读取仍可用（read / glob / grep 走 SFTP）。要执行命令，请切到 `workspace-write` 或 `danger-full-access`。",
  "- 文件写入须落在已挂载工作区根或该主机 `/tmp` 内，否则 `FS_OUTSIDE_WORKSPACE`；工作区被停用时返回 `FS_PERMISSION_DENIED`（`the remote workspace is detached`），需先 `ssh_workspace_enable`。这些围栏不受扩展权限影响。",
  "- `workspace-write` 下写入还须落在本会话自己的工作区或会话附加目录（Other directories of this session）内：写未授权的兄弟目录或其他未授权的目录返回 `FS_SANDBOX_DENIED`（该主机 `/tmp` 除外）；远端命令仍以远端登录用户权限运行。",
  "- 会话附加目录只在上下文里列出完整 `ssh://` 路径，不改变会话 cwd：裸相对路径只相对会话 cwd 解析，读写附加目录请使用完整的 `ssh://<别名>/<远端绝对路径>`。",
  "- 新建、覆盖或修改远端文件（含会话附加目录与其他已挂载 SSH 主机的目录）优先用原生 write / edit / apply_patch，路径传完整 `ssh://<别名>/<远端绝对路径>`（别名可不同于会话 cwd 的主机，如 `ssh://build-host/srv/app/src/a.txt`）；不要用 `ssh_workspace_exec` 或 shell 的 `>`、`>>`、`tee`、`sed -i`、`rm` 代替文件写入或删除——shell 写入不受 `workspace-write` 目录写入围栏约束、没有版本守卫与 diff 卡片。执行命令、构建或测试才用 shell / `ssh_workspace_exec`。",
  "- 回复正文给用户提及远端文件、希望用户能点开在右侧预览时，写 Markdown 链接：链接文字写简短文件名，() 里写完整 `ssh://<别名>/<远端绝对路径>`（如 [a.txt](ssh://build-host/srv/app/src/a.txt)，路径末尾可加 `:行号` 跳行）。插件会接管 `ssh://` 链接的左键点击，按链接里的别名和路径在右侧预览打开（不同主机别名不会混淆，外观保持宿主原生链接样式）。只有非会话主机且不需点击时才用反引号包完整路径供复制；不要把 `ssh://` 当链接文字铺满正文。工具调用参数的路径规则不变，仍传完整 `ssh://` 路径。",
  "- 被停用的工作区拒绝除 SSH 连接外的一切操作（读写、列目录、变更监视、执行、终端、glob/grep/git、传输）；这不是文件不存在，用 `ssh_workspace_enable` 恢复。"
].join("\n");
const LOCAL_PASSTHROUGH_GUIDANCE = [
  "本机路径直通：聊天框上传的非图片附件在本机 `$DSH_HOME/attachments`；在 `ssh://` 会话中按本机绝对路径读取（read / node:fs），不要当作远端路径。",
  "消息中用 `@` 显式引用的本机绝对路径同样按本机读取：Windows 盘符/UNC 路径一律本机；POSIX 路径先按远端解析，远端不存在时才回退到本机同名文件，回退内容末尾附 `[ssh-workspace]` 标记。其他绝对路径仍为远端路径。",
  "需要明确读本机时，在路径前加设置中启用的本机 scheme 前缀（默认 `local:`，如 `local:/Volumes/SSD/a.md`、`local:F:\\123.txt`）；前缀表示意图、不属于路径，未启用的前缀会以 `FS_PERMISSION_DENIED` 拒绝，不会静默改为远端。",
  "直通边界：仅覆盖经 `ctx.fs` 的文件调用（宿主 write / edit / read_image、node:fs，以及 ops 预设未被替换的 read）。dsh-ops 的 inspect_local_file / read_files / glob / grep / ops_bash 会用会话 cwd 启动本机子进程，在 `ssh://` 会话必然失败（EXECUTOR_UNAVAILABLE 或 invalid workdir），这是预期行为；不要重试或用其他本机 shell 绕过。读远端用 `ssh_workspace_exec` / `ssh_workspace_shell`；读本机文件可先用 `ssh_workspace_transfer` 上传到该主机 `/tmp` 再读。"
].join("\n");
function hostReferencesInMessage(message, options = {}) {
  if (message?.role !== "user" || !Array.isArray(message.content)) return [];
  const found = [];
  for (const block of message.content) {
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    found.push(...hostReferencePathsInText(block.text, options));
  }
  return found;
}
function optionalService(ctx, name2) {
  if (ctx === void 0 || ctx === null) return void 0;
  try {
    const viaGet = typeof ctx.get === "function" ? ctx.get(name2) : void 0;
    if (viaGet !== void 0 && viaGet !== null) return viaGet;
  } catch {
  }
  try {
    return ctx[name2];
  } catch {
    return void 0;
  }
}
function recordSessionHostReferences(passthrough, session) {
  if (typeof passthrough?.addHostReference !== "function") return;
  let messages;
  try {
    messages = session?.deriveMessages?.() ?? [];
  } catch {
    return;
  }
  const options = { platform: passthrough.platform, scheme: passthrough.scheme };
  for (const message of messages) {
    for (const spelling of hostReferencesInMessage(message, options)) passthrough.addHostReference(spelling);
  }
}
function readWebServerBindHost(webServer) {
  try {
    const host = webServer?.host;
    if (typeof host === "string") return host;
  } catch {
  }
  try {
    const host = webServer?.config?.host;
    return typeof host === "string" ? host : void 0;
  } catch {
    return void 0;
  }
}
const EXTRA_DIR_LEASE_SWEEP_MS = 5 * 60 * 1e3;
function recordDiagnostic(engine, message, kind = KINDS.degraded) {
  try {
    engine.diagnostics?.record?.(kind, message);
  } catch {
  }
}
async function probeEnvironmentBridge({ router, environments, realpath } = {}) {
  let roots = [];
  try {
    roots = (router?.listRoots?.() ?? []).filter((path) => isRemotePath(path));
  } catch {
    roots = [];
  }
  if (roots.length === 0) return { verify: "skip", reason: "no mounted remote root to probe" };
  const root = roots[0];
  const readlink = typeof realpath === "function" ? realpath : realpathOf;
  try {
    if (typeof environments?.unavailable !== "function") {
      return { verify: "failed", reason: "the workspace registry exposes no environments.unavailable to probe" };
    }
    const unavailable = await environments.unavailable([{ kind: "dir", path: root }]);
    if (!Array.isArray(unavailable)) {
      return { verify: "failed", reason: "environments.unavailable did not answer an array" };
    }
    if (unavailable.length !== 0) {
      return {
        verify: "failed",
        reason: `environments.unavailable reported ${unavailable.length} unusable path(s) for the mounted root ${root}`
      };
    }
    const resolved = await readlink(root);
    if (typeof resolved !== "string" || !resolved.startsWith("ssh://")) {
      return {
        verify: "failed",
        reason: `realpath(${root}) answered ${JSON.stringify(resolved)} instead of a canonical ssh:// spelling — the node:fs bridge is not live`
      };
    }
    let resolvedCanonical;
    let rootCanonical;
    try {
      const resolvedParts = parseRemotePath(resolved);
      const rootParts = parseRemotePath(root);
      resolvedCanonical = resolvedParts === void 0 ? void 0 : formatRemotePath(resolvedParts.alias, resolvedParts.remotePath);
      rootCanonical = rootParts === void 0 ? void 0 : formatRemotePath(rootParts.alias, rootParts.remotePath);
    } catch {
      resolvedCanonical = void 0;
      rootCanonical = void 0;
    }
    if (resolvedCanonical === void 0 || rootCanonical === void 0 || resolvedCanonical !== rootCanonical) {
      return {
        verify: "failed",
        reason: `realpath(${root}) answered ${resolved}, which does not name the mounted root`
      };
    }
    return { verify: "ok" };
  } catch (error) {
    return { verify: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}
function apply(ctx, config = {}) {
  if (config.enabled === false) return;
  const dependencyFailures = probeDependencyFailures();
  const passthrough = buildPassthrough(config.localPassthrough, {
    env: process.env,
    home: homedir(),
    scheme: config.localPassthroughScheme,
    remoteMissFallback: config.localPassthroughFallback === true,
    warn: (message) => ctx.logger?.warn?.(message)
  });
  if (passthrough.enabled) {
    ctx.logger?.info?.(`ssh-workspace: local passthrough enabled for ${passthrough.prefixes.join(", ")}`);
  }
  const engine = new SshWorkspaceEngine({
    logger: ctx.logger,
    ...config.engine ?? {},
    ...config.transferConcurrency === void 0 ? {} : { transferConcurrency: config.transferConcurrency }
  });
  engine.dependencyFailures = dependencyFailures;
  for (const failure of dependencyFailures) ctx.logger?.warn?.(`ssh-workspace: ${failure.detail}`);
  let fsCleanupInstalled = false;
  const commandAudit = engine.audit ?? new CommandAudit();
  const stateHome = typeof process.env.DSH_HOME === "string" && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : homedir() + "/.dsh";
  let auditSettings = { retention: AUDIT_CAPACITY, diskBytes: AUDIT_DISK_BYTES_DEFAULT };
  try {
    const stored = engine.store?.entryStore?.audit?.();
    if (stored !== void 0) auditSettings = { ...auditSettings, ...stored };
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the audit settings: ${error instanceof Error ? error.message : String(error)}`);
  }
  const commandLog = new CommandLog({
    file: commandLogPath(stateHome),
    audit: commandAudit,
    logger: ctx.logger,
    diagnostics: engine.diagnostics,
    retention: auditSettings.retention,
    diskBytes: auditSettings.diskBytes
  });
  const operations = new OperationJournal({ dir: operationJournalDir(stateHome), logger: ctx.logger });
  try {
    const recovered = operations.recover();
    if (recovered > 0) {
      ctx.logger?.warn?.(`ssh-workspace: recovered ${recovered} filesystem operation(s) whose outcome is unknown`);
    }
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not recover the operation journal: ${error instanceof Error ? error.message : String(error)}`);
  }
  engine.operations = operations;
  try {
    commandAudit.setCapacity(auditSettings.retention);
    const restored = commandAudit.restore(commandLog.load());
    if (restored > 0) ctx.logger?.info?.(`ssh-workspace: restored ${restored} command audit entr${restored === 1 ? "y" : "ies"}`);
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not restore the command log: ${error instanceof Error ? error.message : String(error)}`);
  }
  engine.audit = commandAudit;
  engine.commandLog = commandLog;
  commandAudit.onChange = (entry) => {
    if (entry === void 0) commandLog.trimNow();
    else commandLog.enqueue(entry);
  };
  ctx.effect(() => () => {
    if (fsCleanupInstalled) return;
    commandLog.dispose();
    engine.dispose();
  }, "ssh-workspace: engine fallback cleanup");
  const installSeam = (id, absent, install2, options = {}) => installSeamOn({
    engine,
    logger: ctx.logger,
    id,
    absent,
    install: install2,
    shapes: options.shapes ?? shapesOf(id),
    resolve: options.resolve,
    onFailedInstall: options.onFailedInstall
  });
  let detachedWorkspaces = [];
  try {
    detachedWorkspaces = engine.store.entryStore.workspaces().disabled;
    engine.setDisabledWorkspaces(detachedWorkspaces);
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the detached-workspace list: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const encrypted = engine.store.entryStore.encryptStoredSecrets();
    if (encrypted > 0) {
      ctx.logger?.info?.(`ssh-workspace: encrypted ${encrypted} host secret(s) that were still stored in plaintext`);
    }
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not encrypt stored host secrets: ${error instanceof Error ? error.message : String(error)}`);
  }
  const passthroughSettings = new PassthroughSettings({
    store: engine.store.entryStore,
    matcher: passthrough,
    defaults: {
      scheme: config.localPassthroughScheme,
      remoteMissFallback: config.localPassthroughFallback === true
    },
    logger: ctx.logger
  });
  const appliedPassthrough = passthroughSettings.activate();
  if (passthrough.enabled) {
    ctx.logger?.info?.(`ssh-workspace: local scheme "${appliedPassthrough.scheme}:", remote-miss fallback ${appliedPassthrough.remoteMissFallback ? "on" : "off"}`);
  }
  const forwards = new ForwardManager({ engine, logger: ctx.logger });
  const savedForwards = new SavedForwardManager({ forwards, store: engine.store.entryStore, logger: ctx.logger });
  forwards.onClosed = (entry, reason) => {
    savedForwards.noteClosed(entry, reason);
  };
  const reverseForwards = new ReverseForwardManager({ engine, logger: ctx.logger });
  engine.onReconnected = (alias) => {
    if (typeof savedForwards.reopenEnabled !== "function") return;
    savedForwards.reopenEnabled(alias).catch((error) => {
      ctx.logger?.warn?.(`ssh-workspace: could not restore port forwards for ${alias} after reconnecting: ${error instanceof Error ? error.message : String(error)}`);
    });
    reverseForwards.closeForAlias(alias, "SSH connection closed");
  };
  engine.addWantedCheck((alias) => savedForwards.hasEnabled(alias));
  const intentStore = engine.store.entryStore;
  const hasHostIntent = (alias) => {
    try {
      return intentStore?.autoConnectHosts?.().includes(alias) === true;
    } catch {
      return false;
    }
  };
  engine.addWantedCheck(hasHostIntent);
  engine.addKeepAliveCheck(hasHostIntent);
  const shells = new ShellManager({ engine, logger: ctx.logger });
  try {
    const entryStore = engine.store.entryStore;
    const disabled = new Set(entryStore.load().filter((entry) => entry.enabled === false).map((entry) => entry.alias));
    for (const alias of entryStore.disabledAliases()) disabled.add(alias);
    engine.setDisabledHosts([...disabled]);
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the switched-off hosts: ${error instanceof Error ? error.message : String(error)}`);
  }
  let terminalRouterRef;
  const hostDisabler = new HostDisabler({
    engine,
    store: engine.store.entryStore,
    shells,
    forwards,
    savedForwards,
    reverseForwards,
    watches: () => router?.watchRegistry,
    terminals: () => terminalRouterRef,
    logger: ctx.logger
  });
  if (passthrough.enabled) {
    const noteSession = (session) => {
      if (passthrough.hostReferences.length > HOST_REFERENCE_SCAN_LIMIT) return;
      recordSessionHostReferences(passthrough, session);
    };
    ctx.on("session/created", (session) => {
      noteSession(session);
    }, { global: true });
    ctx.on("session/event", (session, event) => {
      if (event?.type !== "user/message") return;
      const options = { platform: passthrough.platform, scheme: passthrough.scheme };
      for (const spelling of hostReferencesInMessage(event.data, options)) passthrough.addHostReference(spelling);
    }, { global: true });
    try {
      for (const session of ctx.sessions?.list?.() ?? []) noteSession(session);
    } catch (error) {
      ctx.logger?.warn?.(`ssh-workspace: could not scan existing sessions for @ references: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const inSshWorkspace = (session) => {
    if (!session) return false;
    let cwd;
    try {
      cwd = optionalService(ctx, "workingDirectory")?.get?.(session);
    } catch {
    }
    if (typeof cwd !== "string") cwd = session.header?.cwd;
    try {
      return parseRemotePath(cwd) !== void 0;
    } catch {
      return false;
    }
  };
  const localToolGroupsOf = () => {
    try {
      const store = engine.store?.entryStore;
      if (typeof store?.preferences === "function") return store.preferences().localToolGroups;
    } catch {
    }
    return DEFAULT_LOCAL_TOOL_GROUPS;
  };
  if (config.announceToAgent === true) {
    try {
      const systemPrompt = ctx.get("systemPrompt");
      if (systemPrompt) {
        ctx.effect(
          () => systemPrompt.section({
            name: "plugin:dsh-ssh-workspace",
            order: SECTION_ORDER,
            text: ({ session, scope }) => {
              if (!inSshWorkspace(session ?? scope?.session)) return "";
              return passthrough.enabled ? `${SSH_WORKSPACE_GUIDANCE}

${LOCAL_PASSTHROUGH_GUIDANCE}` : SSH_WORKSPACE_GUIDANCE;
            }
          }),
          "ssh-workspace: guidance"
        );
      }
    } catch {
    }
  }
  let router;
  const install = (scoped) => {
    router = installSeam(
      "PATCH-fs",
      "ctx.fs is not mounted in this composition; the remote workspace cannot be served",
      () => installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemoteFileSystem(scoped.get("fs"));
        }
      }
    );
    if (router === void 0) {
      scoped.logger?.warn?.("ssh-workspace: the remote workspace cannot be served");
      return;
    }
    engine.attachFileSystem(router);
    installBuiltinBridge({ engine, router, logger: scoped.logger, passthrough });
    scoped.effect(() => {
      fsCleanupInstalled = true;
      return () => {
        uninstallBuiltinBridge();
        uninstallRemoteFileSystem(scoped.get("fs"));
        shells.dispose();
        reverseForwards.dispose();
        forwards.dispose();
        commandLog.dispose();
        engine.dispose();
        fsCleanupInstalled = false;
      };
    }, "ssh-workspace: fs patch");
    scoped.effect(
      () => {
        const tools = workspaceTools(ctx, engine, router, forwards, shells, reverseForwards, remoteSkills);
        if (typeof ctx.tools.include === "function") {
          const byName = new Map(tools.map((tool) => [tool.name, tool]));
          const visibleTo = (name2, scope, groups) => {
            if (scope === void 0 || inSshWorkspace(scope?.session)) return true;
            return localToolEnabled(name2, groups);
          };
          return ctx.tools.include({
            getAll(scope) {
              if (scope === void 0) return tools;
              const groups = localToolGroupsOf();
              return tools.filter((tool) => visibleTo(tool.name, scope, groups));
            },
            get(name2, scope) {
              const tool = byName.get(name2);
              return tool && visibleTo(name2, scope, localToolGroupsOf()) ? tool : void 0;
            }
          });
        }
        const whenFor = (name2) => ({ agent }) => {
          if (agent === void 0 || agent === null) return false;
          return inSshWorkspace(agent.session) || localToolEnabled(name2, localToolGroupsOf());
        };
        const installed = tools.map((tool) => ctx.tools.register(tool, { when: whenFor(tool.name) }));
        if (typeof ctx.tools.resolve !== "function") {
          const names = tools.map((tool) => tool.name);
          const restricted = /* @__PURE__ */ new WeakSet();
          const restrictLocal = (agent) => {
            if (agent === void 0 || agent === null || restricted.has(agent) || inSshWorkspace(agent.session)) return;
            let agentTools;
            try {
              agentTools = agent.ctx?.get?.("tools");
            } catch {
              agentTools = void 0;
            }
            if (typeof agentTools?.restrict !== "function") return;
            const groups = localToolGroupsOf();
            const deny = names.filter((name2) => {
              if (localToolEnabled(name2, groups)) return false;
              try {
                return ctx.tools.get(name2) !== void 0;
              } catch {
                return false;
              }
            });
            if (deny.length === 0) return;
            try {
              agentTools.restrict({ deny });
              restricted.add(agent);
            } catch (error) {
              ctx.logger?.warn?.(`ssh-workspace: could not hide the SSH tools from a local agent: ${error instanceof Error ? error.message : String(error)}`);
            }
          };
          installed.push(scoped.on("agent/created", ({ agent }) => {
            restrictLocal(agent);
          }));
          try {
            for (const agent of optionalService(ctx, "agents")?.list?.() ?? []) restrictLocal(agent);
          } catch {
          }
        }
        return () => {
          for (const dispose of installed) dispose();
        };
      },
      "ssh-workspace: tools"
    );
  };
  const startSavedForwards = () => {
    setTimeout(() => {
      savedForwards.autoStart().catch((error) => {
        ctx.logger?.warn?.(`ssh-workspace: could not auto-open saved port forwards: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, 0);
  };
  startSavedForwards();
  const restoreAutoConnect = () => {
    setTimeout(() => {
      let aliases = [];
      try {
        aliases = intentStore?.autoConnectHosts?.() ?? [];
      } catch {
      }
      if (aliases.length === 0) return;
      for (const alias of aliases) engine.autoConnectPending.add(alias);
      (async () => {
        let connected = 0;
        for (const alias of aliases) {
          if (!hasHostIntent(alias)) {
            engine.autoConnectPending.delete(alias);
            continue;
          }
          try {
            await engine.acquire(alias);
            connected += 1;
          } catch (error) {
            try {
              engine.diagnostics?.record?.("reconnect", `could not reconnect ${alias} on startup: ${error instanceof Error ? error.message : String(error)}`, { alias });
            } catch {
            }
          } finally {
            engine.autoConnectPending.delete(alias);
          }
        }
        if (connected > 0) {
          ctx.logger?.info?.(`ssh-workspace: reconnected ${connected} host(s) the user had switched on`);
        }
      })().catch((error) => {
        ctx.logger?.warn?.(`ssh-workspace: auto-connect restore failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, 0);
  };
  restoreAutoConnect();
  const remoteSkills = new RemoteSkillsProvider({
    engine: () => engine,
    roots: () => router?.listRoots?.() ?? [],
    config: config.remoteSkills,
    userDirs: config.remoteUserSkillDirs,
    logger: ctx.logger,
    diagnostics: engine.diagnostics
  });
  ctx.inject(["fs"], install);
  ctx.inject(["skills"], (scoped) => {
    try {
      scoped.skills.registerProvider((registration) => {
        remoteSkills.attach(registration);
        return remoteSkills;
      });
    } catch (error) {
      scoped.logger?.warn?.("ssh-workspace: remote skills are not registered: " + (error instanceof Error ? error.message : String(error)));
      return;
    }
    scoped.effect(() => () => {
      remoteSkills.invalidate();
    }, "ssh-workspace: remote skills");
  });
  ctx.inject(["sessionProjections"], (scoped) => {
    const installed = installProjectionRelaxation(scoped, { logger: scoped.logger });
    if (installed === void 0) {
      scoped.logger?.warn?.("ssh-workspace: sessionProjections was not available; stored ssh:// sessions may fail to load");
      return;
    }
    engine.noteUpstreamWorkaround(installed.id, { probe: installed.probe, detail: installed.detail });
    scoped.effect(() => () => {
      uninstallProjectionRelaxation(scoped);
    }, "ssh-workspace: projection schema");
  });
  ctx.inject(["sandbox"], (scoped) => {
    const sandboxRouter = installSeam(
      "PATCH-sandbox",
      "ctx.sandbox is not mounted in this composition; there is no provider to localize, and nothing to fix",
      () => installRemoteSandbox(scoped, { logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemoteSandbox(scoped.get("sandbox"));
        }
      }
    );
    if (sandboxRouter === void 0) {
      scoped.logger?.info?.("ssh-workspace: workspace-root localization for remote sessions is not installed");
      return;
    }
    scoped.effect(() => () => {
      uninstallRemoteSandbox(scoped.get("sandbox"));
    }, "ssh-workspace: sandbox patch");
  });
  ctx.inject(["fs", "workspaceFiles"], (scoped) => {
    const getWorkspaceFiles = () => {
      try {
        return scoped.get("workspaceFiles");
      } catch {
        return void 0;
      }
    };
    const bridge = installSeam(
      "PATCH-workspace-files",
      "ctx.workspaceFiles is not mounted in this composition; native file API calls for ssh:// locations are unavailable",
      () => installWorkspaceFilesBridge(scoped),
      {
        resolve: (service) => service === "workspaceFiles" ? getWorkspaceFiles() : scoped.get(service),
        onFailedInstall: () => {
          uninstallWorkspaceFilesBridge(getWorkspaceFiles());
        }
      }
    );
    if (bridge === void 0) return;
    scoped.effect(() => () => {
      uninstallWorkspaceFilesBridge(getWorkspaceFiles());
    }, "ssh-workspace: workspaceFiles ssh:// bridge");
  });
  ctx.inject(["shell"], (scoped) => {
    const shellRouter = installSeam(
      "PATCH-shell",
      "ctx.shell is not mounted in this composition; remote command execution is disabled",
      () => installRemoteShell(scoped, { engine, logger: scoped.logger, passthrough }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemoteShell(scoped.get("shell"));
        }
      }
    );
    if (shellRouter === void 0) {
      scoped.logger?.warn?.("ssh-workspace: remote command execution is disabled");
      return;
    }
    scoped.effect(() => () => {
      uninstallRemoteShell(scoped.get("shell"));
    }, "ssh-workspace: shell patch");
  });
  ctx.inject(["subprocess"], (scoped) => {
    const subprocessRouter = installSeam(
      "PATCH-subprocess",
      "ctx.subprocess is not mounted in this composition; remote glob/grep and git support are disabled",
      () => installRemoteSubprocess(scoped, { engine, logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemoteSubprocess(scoped.get("subprocess"));
        }
      }
    );
    if (subprocessRouter === void 0) {
      scoped.logger?.warn?.("ssh-workspace: remote glob/grep and git support are disabled");
      return;
    }
    scoped.effect(() => () => {
      uninstallRemoteSubprocess(scoped.get("subprocess"));
    }, "ssh-workspace: subprocess patch");
  });
  ctx.inject(["ptcRuntime"], (scoped) => {
    const ptcRouter = installSeam(
      "PATCH-ptc",
      "ctx.ptcRuntime is not mounted in this composition; program execution for remote sessions is not localized",
      () => installRemotePtc(scoped, { logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemotePtc(scoped.get("ptcRuntime"));
        }
      }
    );
    if (ptcRouter === void 0) {
      scoped.logger?.info?.("ssh-workspace: program execution for remote sessions is not localized");
      return;
    }
    scoped.effect(() => () => {
      uninstallRemotePtc(scoped.get("ptcRuntime"));
    }, "ssh-workspace: ptc patch");
  });
  ctx.inject(["subprocess"], (scoped) => {
    const terminalRouter = installSeam(
      "PATCH-terminal",
      "ctx.subprocess is not mounted in this composition; remote terminals are disabled",
      () => installRemoteTerminal(scoped, { engine, logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => {
          uninstallRemoteTerminal(scoped.get("subprocess"));
        }
      }
    );
    if (terminalRouter === void 0) {
      scoped.logger?.warn?.("ssh-workspace: remote terminals are disabled");
      return;
    }
    terminalRouterRef = terminalRouter;
    scoped.effect(() => () => {
      uninstallRemoteTerminal(scoped.get("subprocess"));
    }, "ssh-workspace: terminal patch");
  });
  ctx.inject(["terminalController", "workingDirectory"], (pickerCtx) => {
    const shells2 = installSeam(
      "PATCH-shell-discovery",
      "ctx.terminalController is not mounted in this composition; the shell picker stays local",
      () => installShellDiscovery(pickerCtx, { engine, logger: pickerCtx.logger }),
      {
        resolve: (service) => pickerCtx.get(service),
        onFailedInstall: () => {
          uninstallShellDiscovery(pickerCtx.get("terminalController"));
        }
      }
    );
    if (shells2 === void 0) return;
    pickerCtx.effect(() => () => {
      uninstallShellDiscovery(pickerCtx.get("terminalController"));
    }, "ssh-workspace: shell discovery patch");
  });
  let ownershipClaimStarted = false;
  ctx.inject(["fs", "workspaceRegistry"], (scoped) => {
    const activeRouter = router ?? installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem);
    if (activeRouter === void 0) return;
    const registry = scoped.get("workspaceRegistry");
    if (typeof registry?.list !== "function") return;
    const detached = detachedWorkspaces;
    const detachedSet = new Set(detached);
    const restored = syncEnvironmentRoots({
      router: activeRouter,
      registry,
      detached: detachedSet,
      disabledHosts: engine.disabledHosts
    });
    for (const failure of restored.errors) {
      const message = `could not re-mount "${failure.path}": ${failure.error}`;
      scoped.logger?.warn?.(`ssh-workspace: ${message}`);
      recordDiagnostic(engine, message);
    }
    if (restored.restored.length > 0) {
      scoped.logger?.info?.(`ssh-workspace: re-mounted ${restored.restored.length} remote root(s) from the workspace registry`);
    }
    if (detachedSet.size > 0) scoped.logger?.info?.(`ssh-workspace: ${detachedSet.size} detached remote workspace(s) left unserved`);
    void (async () => {
      try {
        const reconciled = await reconcileExtraDirLeases({
          router: activeRouter,
          registry,
          detached: detachedSet,
          disabledHosts: engine.disabledHosts
        });
        if (reconciled.removed.length > 0) {
          scoped.logger?.info?.(`ssh-workspace: reconciled ${reconciled.removed.length} stale extra directory root(s)`);
        }
        for (const failure of reconciled.errors) {
          const message = `could not reconcile extra directory root "${failure.path}": ${failure.error}`;
          scoped.logger?.warn?.(`ssh-workspace: ${message}`);
          recordDiagnostic(engine, message);
        }
      } catch (error) {
        const message = `extra directory lease reconcile failed: ${failureReason(error)}`;
        scoped.logger?.warn?.(`ssh-workspace: ${message}`);
        recordDiagnostic(engine, message);
      }
      try {
        const bridge = await probeEnvironmentBridge({
          router: activeRouter,
          environments: registry.environments
        });
        engine.environmentBridge = bridge;
        if (bridge.verify === "failed") {
          const message = `the node:fs/node:path bridge self-check failed: ${String(bridge.reason ?? "unknown reason")} — remote directory environment validation is unavailable; check the plugin load order or restart`;
          scoped.logger?.warn?.(`ssh-workspace: ${message}`);
          recordDiagnostic(engine, message);
        } else if (bridge.verify === "skip") {
          const message = `the node:fs/node:path bridge self-check skipped: ${String(bridge.reason ?? "no reason given")}`;
          scoped.logger?.info?.(`ssh-workspace: ${message}`);
          recordDiagnostic(engine, message);
        }
      } catch (error) {
        engine.environmentBridge = { verify: "failed", reason: failureReason(error) };
        const message = `the node:fs/node:path bridge self-check threw: ${failureReason(error)}`;
        scoped.logger?.warn?.(`ssh-workspace: ${message}`);
        recordDiagnostic(engine, message);
      }
    })().catch(() => {
    });
    scoped.effect(() => {
      const timer = setInterval(() => {
        void reconcileExtraDirLeases({
          router: activeRouter,
          registry,
          detached: detachedSet,
          disabledHosts: engine.disabledHosts
        }).catch((error) => {
          scoped.logger?.warn?.(`ssh-workspace: extra directory lease sweep failed: ${failureReason(error)}`);
        });
      }, EXTRA_DIR_LEASE_SWEEP_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    }, "ssh-workspace: extra directory lease sweep");
    scoped.on("domain/changed", makeWorkspaceDomainLeaseReconciler({
      router: activeRouter,
      registry,
      detached: detachedSet,
      disabledHosts: engine.disabledHosts,
      onFailure: (message) => {
        scoped.logger?.warn?.(`ssh-workspace: ${message}`);
        recordDiagnostic(engine, message);
      }
    }));
    const remoteSessionDirectories = makeRemoteSessionDirectories({
      sessions: optionalService(scoped, "sessions"),
      registry,
      projections: optionalService(scoped, "sessionProjections"),
      workingDirectory: optionalService(scoped, "workingDirectory"),
      agents: optionalService(scoped, "agents"),
      isUsable: (parts) => {
        if (engine.disabledHosts?.has?.(parts.alias) === true) return false;
        if (engine.isDisabledTarget?.(parts.alias, parts.remotePath) === true) return false;
        return isInsideAnyRemoteWorkspace(activeRouter.listRoots(), parts.alias, parts.remotePath);
      }
    });
    scoped.effect(
      () => installRemoteSessionDirectories(remoteSessionDirectories),
      "ssh-workspace: session extra directories"
    );
    const systemPrompt = optionalService(scoped, "systemPrompt");
    if (systemPrompt && typeof systemPrompt.context === "function") {
      const baseOrder = typeof systemPrompt.getContextOrder === "function" ? systemPrompt.getContextOrder("OTHER_DIRECTORIES") : void 0;
      scoped.effect(() => {
        try {
          return systemPrompt.context({
            name: "dsh-ssh-workspace:other-directories",
            order: Number.isFinite(baseOrder) ? baseOrder + 1 : 106,
            required: true,
            interpolate: false,
            text: ({ session, agent }) => {
              const target = session ?? agent?.session;
              if (target === void 0 || target === null) return "";
              let hostPolicy;
              try {
                hostPolicy = optionalService(scoped, "sandboxPolicy")?.resolve?.({ session: target });
              } catch {
                hostPolicy = void 0;
              }
              return otherDirectoriesPromptText(remoteSessionDirectories.forSession(target), extraRemoteRootsOf(hostPolicy));
            }
          });
        } catch (error) {
          const message = `could not register other-directories context: ${failureReason(error)}`;
          scoped.logger?.warn?.(`ssh-workspace: ${message}`);
          recordDiagnostic(engine, message);
          return () => {
          };
        }
      }, "ssh-workspace: other directories context");
    }
    if (ownershipClaimStarted) return;
    ownershipClaimStarted = true;
    const snapshot = emptyOwnershipSnapshot();
    engine.ownership = snapshot;
    void (async () => {
      try {
        await reclaimOwnership({
          registry,
          detached: [...detachedSet],
          readHeaders: makeSessionHeaderReader({
            sessionQuery: optionalService(ctx, "sessionQuery"),
            sessionPersistence: optionalService(ctx, "sessionPersistence")
          }),
          diagnostics: engine.diagnostics,
          snapshot,
          // Rebuilds the Host session index BEFORE any claim: a startup that
          // indexed while this plugin was off marks every `ssh://` cwd invalid,
          // and `attachSession` short-circuits on an id the record already holds,
          // so only a re-index can prove the membership again — see
          // `makeIndexRebuilder`. The cost is one store listing plus one
          // `realpath`/`stat` per stored session, all bounded by a deadline.
          rebuildIndex: makeIndexRebuilder(registry),
          // After a successful rebuild the registry already answers with the
          // repaired membership, but the workspace feed only re-reads it on a
          // table change — so a client that subscribed while the index was
          // stale would keep showing empty workspaces until the page reloads.
          // Announcing the repaired view is what makes the repair live.
          republish: makeWorkspaceRepublisher(scoped, registry)
        });
        if (snapshot.reclaimed > 0) {
          scoped.logger?.info?.(`ssh-workspace: re-claimed ${snapshot.reclaimed} session(s) for their remote workspace(s)`);
        }
        if (snapshot.pending > 0 && snapshot.indexRebuilt !== "reindexed") {
          scoped.logger?.warn?.(`ssh-workspace: the Host session index was not rebuilt (${String(snapshot.indexRebuilt ?? "not attempted")}); a DSH restart is required to bring the sessions back`);
        }
        if (snapshot.degraded !== null) {
          scoped.logger?.warn?.(`ssh-workspace: session ownership was not checked — ${snapshot.degraded}`);
        }
      } catch (error) {
        engine.ownership = {
          ...emptyOwnershipSnapshot(),
          skipped: [...detachedSet],
          degraded: `the ownership re-claim failed: ${failureReason(error)}`
        };
        engine.ownership.stage = "done";
        scoped.logger?.warn?.(`ssh-workspace: session ownership re-claim failed: ${failureReason(error)}`);
      }
    })().catch(() => {
    });
  });
  ctx.inject(["fs", "webServer"], (scoped) => {
    const webServer = scoped.get("webServer");
    if (webServer === void 0 || webServer === null) return;
    const activeRouter = router ?? installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem);
    if (activeRouter === void 0) return;
    scoped.effect(
      () => {
        const routes = makeRoutes({
          engine,
          router: activeRouter,
          forwards,
          reverseForwards,
          savedForwards,
          passthroughSettings,
          shells,
          remoteSkills,
          disabler: hostDisabler,
          ctx: scoped,
          allowLan: resolveAllowLan({ configAllowLan: config.allowLan, bindHost: readWebServerBindHost(webServer) }),
          allowedHosts: Array.isArray(config.allowedHosts) ? config.allowedHosts : []
        });
        const disposers = routes.map((route) => webServer.register(route));
        scoped.logger?.info?.(`ssh-workspace: registered ${routes.length} HTTP routes for the browser half`);
        return () => {
          for (const dispose of disposers) dispose();
        };
      },
      "ssh-workspace: routes"
    );
  });
}
import { formatRemotePath as formatRemotePath2, parseRemotePath as parseRemotePath2, isRemotePath as isRemotePath2, normalizeRemotePath } from "./core/protocol.js";
export {
  LOCAL_PASSTHROUGH_GUIDANCE,
  RemoteFileSystem,
  SSH_WORKSPACE_GUIDANCE,
  SshWorkspaceEngine,
  apply,
  formatRemotePath2 as formatRemotePath,
  inject,
  isRemotePath2 as isRemotePath,
  name,
  normalizeRemotePath,
  parseRemotePath2 as parseRemotePath,
  probeEnvironmentBridge
};
