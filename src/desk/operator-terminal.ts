/**
 * The operator's terminal for a Horizon that runs as a service (`horizon-terminal` on an installed gateway).
 *
 * Pairing codes and confirmation codes go to the terminal only. A service has none, so without this nobody could pair a browser
 * or confirm an operation there. The operator attaches a terminal through a Unix socket, and that terminal is the Horizon
 * terminal until it leaves.
 *
 * Who may attach is decided by the directory: it must belong to this process's account and be closed to everyone else (0700), or
 * the socket is not opened. On the gateway that account is the service's own, so attaching needs sudo. Codes pass through the
 * socket and are written to no file and no log. One terminal at a time: a new one replaces the one before.
 */
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";

export interface AttachedTerminal {
  /** Shows a line. False when no terminal is attached. */
  readonly terminal: (line: string) => boolean;
}

export interface OperatorTerminal extends AttachedTerminal {
  readonly attached: () => boolean;
  readonly stop: () => void;
}

export interface OperatorTerminalEvents {
  /** A terminal attached. `show` writes to that terminal only. */
  readonly attached: (show: (line: string) => void) => void;
  /** The terminal left or was replaced. What it showed is out of reach now. */
  readonly left: () => void;
  /** The person typed a line on it. */
  readonly typed: (line: string, show: (line: string) => void) => Promise<void>;
}

/** A typed line longer than this is not a code; the terminal is dropped instead of buffering it. */
const LONGEST_LINE = 256;

/** Control and direction-changing characters, which could redraw or disguise what the terminal shows. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;

/** Text from a case or a page, made safe and short enough to show on a terminal. */
export function terminalText(text: string, longest = 200): string {
  const plain = text.replace(UNSAFE, " ").trim();
  return plain.length > longest ? `${plain.slice(0, longest)}…` : plain;
}

/** Opens the socket at `path`. Throws when its directory is not this account's own private directory. */
export async function openOperatorTerminal(path: string, events: OperatorTerminalEvents): Promise<OperatorTerminal> {
  const dir = lstatSync(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) {
    throw new Error(`the folder of the operator terminal's socket (${dirname(path)}) must belong to Horizon's own account and be closed to everyone else (0700)`);
  }
  try {
    // Left by a run that did not end cleanly. Anything that is not a socket is not ours to remove.
    if (lstatSync(path).isSocket()) unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  let current: Socket | null = null;
  const server = createServer((socket) => {
    const show = (line: string): void => {
      if (!socket.destroyed) socket.write(`${line}\n`);
    };
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (current !== socket) return;
      current = null;
      events.left();
    });
    if (current !== null) {
      current.end("Another terminal was attached, so this one is closed.\n");
      events.left();
    }
    current = socket;
    let pending = "";
    let turn: Promise<void> = Promise.resolve();
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      // A terminal that was replaced has no say any more.
      if (current !== socket) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      if (pending.length > LONGEST_LINE || lines.some((line) => line.length > LONGEST_LINE)) {
        socket.destroy();
        return;
      }
      for (const line of lines) {
        // Asked again here: the terminal may have been replaced while an earlier line was being read.
        turn = turn.then(() => (current === socket ? events.typed(line.trim(), show) : undefined)).catch(() => show("Horizon could not read that. Nothing was confirmed."));
      }
    });
    events.attached(show);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  chmodSync(path, 0o600);

  return {
    attached: () => current !== null,
    terminal: (line) => {
      if (current === null || current.destroyed) return false;
      current.write(`${line}\n`);
      return true;
    },
    stop: () => {
      current?.destroy();
      current = null;
      server.close();
    },
  };
}
