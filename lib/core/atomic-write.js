import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
function writeFileAtomic(file, text, options = {}) {
  const mode = Number.isInteger(options.mode) ? options.mode : 384;
  const temp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(temp, text, { encoding: "utf8", mode });
    renameSync(temp, file);
    try {
      chmodSync(file, mode);
    } catch {
    }
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
    }
    throw error;
  }
}
export {
  writeFileAtomic
};
