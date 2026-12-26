/**
 * The terminal Horizon was started in, read for typed codes. A job in the background is stopped by the system when it reads
 * its terminal, so it is read only when this process is known to be in front.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface, type Interface } from "node:readline";

export interface Look { readonly platform: string; readonly stat: () => string; readonly ps: () => string }
const here: Look = {
  platform: process.platform,
  stat: () => readFileSync("/proc/self/stat", "utf8"),
  ps: () => spawnSync("ps", ["-o", "pgid=,tpgid=", "-p", String(process.pid)], { encoding: "utf8", timeout: 2000 }).stdout,
};
/** Is this process's group the one in front on its terminal? Where that cannot be established, the answer is no. */
export function inForeground(look: Look = here): boolean {
  if (look.platform === "win32") return true; // Windows has no jobs in the background of a terminal.
  try {
    // /proc after the name: state, parent, group, session, terminal, and the group in front on that terminal.
    const fields = look.platform === "linux" ? look.stat().replace(/^.*\) /, "").split(" ") : null;
    const [group, front] = fields ? [fields[2], fields[5]] : look.ps().trim().split(/\s+/);
    return Number(front) > 0 && Number(group) === Number(front);
  } catch {
    return false;
  }
}
/** Null when there is no terminal of its own to read. Ctrl+D closes the reader, and so does stopping Horizon. */
export const openOwnTerminal = (input: NodeJS.ReadStream, front: () => boolean = inForeground): Interface | null => (input.isTTY && front() ? createInterface({ input, terminal: false }) : null);
