/**
 * The confirmation channel of `serve --desktop`, where there is no terminal. The desktop shell holds both of the server's pipes: it
 * says hello on stdin, the server announces a waiting operation on stdout, the shell shows a native dialog, and the answer comes
 * back on stdin. The page has no way to write to those pipes and no route reaches this. Until a shell says hello there is nobody to
 * answer, so the operation stays refused.
 *
 * One question is open at a time, until the shell answers it. The nonce the shell chose is echoed in each announcement, so a line
 * that merely reached the server's stdout some other way is not taken for one.
 */
import { terminalText } from "./operator-terminal.ts";

export const DESKTOP_HELLO = "horizon-desktop-hello";
export const DESKTOP_CONFIRM = "horizon-desktop-confirm";
export const DESKTOP_ANSWER = "horizon-desktop-answer";
/** Longest text a dialog is given. A longer one is cut, and the dialog says so. */
export const DIALOG_LIMIT = 4_000;

/** What is being confirmed, without characters that could disguise it. Cut only past the limit, and then in words. */
export function dialogText(text: string): string {
  const plain = terminalText(text, Number.MAX_SAFE_INTEGER);
  if (plain.length <= DIALOG_LIMIT) return plain;
  return `${plain.slice(0, DIALOG_LIMIT)}\n\n[CUT: ${plain.length - DIALOG_LIMIT} more characters are not shown here. Choose Cancel if you need to see all of it.]`;
}

export interface DesktopConfirm {
  /** A shell has said hello. */
  readonly attached: () => boolean;
  /** Whether this operation's dialog is the open one. */
  readonly open: (pendingId: string) => boolean;
  /** Asks the person. False when another question is still open; nothing is shown then. */
  readonly ask: (pendingId: string, text: string, decide: (approved: boolean) => Promise<unknown>) => boolean;
  /** One line from the shell's end of stdin. Anything else is ignored. */
  readonly receive: (line: string) => Promise<void>;
}

export function desktopConfirm(write: (line: string) => void): DesktopConfirm {
  let nonce: string | null = null;
  let waiting: { readonly id: string; answered: boolean; readonly decide: (approved: boolean) => Promise<unknown> } | null = null;

  const bodyOf = (line: string, marker: string): Record<string, unknown> | null => {
    if (!line.startsWith(`${marker} `)) return null;
    try {
      const body: unknown = JSON.parse(line.slice(marker.length + 1));
      return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  return {
    attached: () => nonce !== null,
    open: (pendingId) => waiting?.id === pendingId,
    ask: (pendingId, text, decide) => {
      if (nonce === null || waiting !== null) return false;
      waiting = { id: pendingId, answered: false, decide };
      write(`${DESKTOP_CONFIRM} ${JSON.stringify({ nonce, id: pendingId, text: dialogText(text) })}`);
      return true;
    },
    receive: async (line) => {
      const hello = bodyOf(line, DESKTOP_HELLO);
      if (hello !== null && typeof hello.nonce === "string" && hello.nonce !== "") nonce ??= hello.nonce;
      const answer = bodyOf(line, DESKTOP_ANSWER);
      const asked = waiting;
      if (answer === null || asked === null || asked.answered || answer.id !== asked.id) return;
      asked.answered = true;
      // The slot is freed only after the decision is recorded, so a press in between does not start a second question.
      try {
        await asked.decide(answer.approve === true);
      } finally {
        waiting = null;
      }
    },
  };
}
