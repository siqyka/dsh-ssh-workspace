const DEFAULT_SFTP_OPERATION_TIMEOUT_MS = 3e4;
const SFTP_OPERATION_TIMEOUT_PROPERTY = "dshSshWorkspaceOperationTimeoutMs";
function sftpOperationTimeoutMs(sftp) {
  const value = sftp?.[SFTP_OPERATION_TIMEOUT_PROPERTY];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : DEFAULT_SFTP_OPERATION_TIMEOUT_MS;
}
function sftpTimeoutError(operation, timeoutMs, path) {
  const where = typeof path === "string" && path !== "" ? ` (${path})` : "";
  const error = new Error(`SFTP ${operation} timed out after ${timeoutMs} ms${where}`);
  error.code = "SFTP_TIMEOUT";
  return error;
}
function withSftpTimeout(sftp, operation, path, invoke) {
  const timeoutMs = sftpOperationTimeoutMs(sftp);
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(sftpTimeoutError(operation, timeoutMs, path));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    const done = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== void 0 && error !== null) reject(error);
      else resolve(value);
    };
    try {
      invoke(done);
    } catch (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    }
  });
}
export {
  DEFAULT_SFTP_OPERATION_TIMEOUT_MS,
  SFTP_OPERATION_TIMEOUT_PROPERTY,
  sftpOperationTimeoutMs,
  sftpTimeoutError,
  withSftpTimeout
};
