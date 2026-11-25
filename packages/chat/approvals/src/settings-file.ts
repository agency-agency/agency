// Derived from devswha/ovis@741a7f1d (MIT), server/claude-settings-file.ts
// Changed: only settingsFile and its two checks are kept; the Windows-only parts (claudeSettingsDir under
// %LOCALAPPDATA%, settingsFileArgs, agentStartArgs) are dropped, the folder is always the caller's, and the error
// messages name the approvals folder.
/**
 * A private file that holds a JSON text (a Claude Code `--settings` layer) or a launch key, named by the sha256 of what it
 * holds, in a folder of the hub's own. It is written with O_CREAT | O_EXCL | O_NOFOLLOW and mode 0600, and every folder
 * on its way and the entry itself are checked by identity (dev, inode) before and after each step, so a link swapped in
 * between the check and Claude Code's read redirects nothing. Claude Code keeps what it read from a settings file at
 * start (2.1.311 pins a settings file's content), so one removed later costs nothing.
 */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, parse, resolve, sep } from "node:path";

/** Make each component without traversing a link; retain identities to check around file operations. */
const cacheDirectory = (dir: string): (() => void) => {
  const absolute = resolve(dir);
  let folder = parse(absolute).root;
  const folders: { path: string; dev: bigint; ino: bigint }[] = [];
  const check = () => {
    for (const folder of folders) {
      const now = lstatSync(folder.path, { bigint: true });
      if (!now.isDirectory() || now.isSymbolicLink() || now.dev !== folder.dev || now.ino !== folder.ino) {
        throw new Error("approvals folder changed");
      }
    }
  };
  for (const component of absolute.slice(folder.length).split(sep).filter(Boolean)) {
    check();
    folder = join(folder, component);
    try { mkdirSync(folder, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stat = lstatSync(folder, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("redirected approvals folder");
    folders.push({ path: folder, dev: stat.dev, ino: stat.ino });
  }
  return check;
};

/** Read only a regular, non-linked entry whose opened and named identities still agree. */
const holds = (path: string, text: string, checkDirectory: () => void): boolean => {
  checkDirectory();
  const named = lstatSync(path, { bigint: true });
  if (!named.isFile() || named.isSymbolicLink()) throw new Error("redirected approvals file");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) throw new Error("non-regular approvals file");
    const again = lstatSync(path, { bigint: true });
    checkDirectory();
    if (opened.ino === 0n || opened.dev !== named.dev || opened.ino !== named.ino
      || !again.isFile() || again.dev !== opened.dev || again.ino !== opened.ino) {
      throw new Error("approvals file changed");
    }
    const content = readFileSync(fd, "utf8");
    const after = lstatSync(path, { bigint: true });
    checkDirectory();
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error("approvals file changed");
    }
    return content === text;
  } finally {
    closeSync(fd);
  }
};

/**
 * The path of a file in `dir` holding `json` (or other text, under another `suffix`), named by its sha256: the same
 * text is one file, written once. Only a file under its name that holds other text (cut short, or edited) is replaced,
 * written under a temporary name and renamed into place so nothing reads half of it.
 */
export function settingsFile(json: string, dir: string, suffix = ".json"): string {
  dir = resolve(dir);
  const path = join(dir, `${createHash("sha256").update(json).digest("hex")}${suffix}`);
  const checkDirectory = cacheDirectory(dir);
  const writeNew = (file: string): void => {
    checkDirectory();
    const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      checkDirectory();
      const opened = fstatSync(fd, { bigint: true });
      const named = lstatSync(file, { bigint: true });
      if (!opened.isFile() || !named.isFile() || opened.dev !== named.dev || opened.ino !== named.ino) {
        throw new Error("approvals file changed");
      }
      writeFileSync(fd, json);
    } finally {
      closeSync(fd);
    }
  };
  try {
    writeNew(path);
    if (!holds(path, json, checkDirectory)) throw new Error("approvals file write changed");
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (holds(path, json, checkDirectory)) return path;
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeNew(temporary);
    checkDirectory();
    // Refuse an entry changed to a link while its replacement was being written.
    holds(path, json, checkDirectory);
    renameSync(temporary, path);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch {}
    // another launch put the same text there first
    if (!holds(path, json, checkDirectory)) throw error;
  }
  if (!holds(path, json, checkDirectory)) throw new Error("approvals file write changed");
  return path;
}
