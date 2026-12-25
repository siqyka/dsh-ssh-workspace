const CONTRACTS = Object.freeze([
  {
    id: "UPSTREAM-1-working-directory-isAbsolute",
    file: "patch/patch-projection.js",
    installs: "installProjectionRelaxation",
    symbols: ["sessionProjections", "register", "registrations", "viewCells", "schema", "refine"],
    retire: "fixed",
    summary: "a stored ssh:// session stops loading, because the projection schema rejects an ssh:// working directory"
  },
  {
    id: "PATCH-fs",
    file: "patch/patch-fs.js",
    installs: "installRemoteFileSystem",
    symbols: ["fs", "resolve", "stat", "readText", "writeText", "writeBytes", "editText", "patchText", "deleteFile", "moveFile", "listDir", "watch"],
    summary: "every ssh:// file tool call fails, because the remote methods are never installed on the deployment backend"
  },
  {
    id: "PATCH-sandbox",
    file: "patch/patch-sandbox.js",
    installs: "installRemoteSandbox",
    symbols: ["sandbox", "confine", "workspaceRoot", "additionalWritableRoots", "sessionId"],
    summary: "no command ever starts in an ssh:// workspace, because the local sandbox provider resolves the remote spelling as a host path and fails closed"
  },
  {
    id: "PATCH-shell",
    file: "patch/patch-shell.js",
    installs: "installRemoteShell",
    symbols: ["shell", "execute", "workdir", "result", "onExpiry"],
    summary: "pwsh/bash commands in an ssh:// workspace run on the WRONG machine — the local one"
  },
  {
    id: "PATCH-subprocess",
    file: "patch/patch-subprocess.js",
    installs: "installRemoteSubprocess",
    symbols: ["subprocess", "spawn", "cwd", "exec"],
    summary: "rg/git spawned with an ssh:// cwd run locally, or fail outright"
  },
  {
    id: "PATCH-ptc",
    file: "patch/patch-ptc.js",
    installs: "installRemotePtc",
    symbols: ["ptcRuntime", "resolve", "cwd", "workspaceRoot"],
    summary: "run_code cannot start in an ssh:// workspace: the PTC worker is spawned (and asked to chdir) with the remote spelling"
  },
  {
    id: "PATCH-terminal",
    file: "patch/patch-terminal.js",
    installs: "installRemoteTerminal",
    symbols: ["terminals", "open", "close", "pty"],
    summary: "a terminal opened in an ssh:// workspace is a local shell with a remote-looking title"
  }
]);
function contractFor(file) {
  return CONTRACTS.find((contract) => contract.file === file);
}
function missingFiles(files) {
  const present = new Set(files);
  return CONTRACTS.filter((contract) => !present.has(contract.file)).map((contract) => contract.file);
}
export {
  CONTRACTS,
  contractFor,
  missingFiles
};
