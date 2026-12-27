/** @jsxImportSource react */
/**
 * The strip across the top (design 5.1). It shows only what the connected parts report; nothing an agent writes can reach it.
 * The Presenting switch replaces project names with stand-ins everywhere in the desk. Settings holds phone control.
 */
import type { ReactNode } from "react";
import { orgWords, rulebookWords, type DeskStatus } from "./model.ts";
import { RemotePanel, type RemoteIo } from "./RemotePanel.tsx";

export interface StatusBarProps {
  readonly status: DeskStatus | null;
  readonly onPresenting: (on: boolean) => void;
  readonly remote?: RemoteIo | null;
}

/** Counted in one word, with their names a press away. Agent work is never put aside: no team works without it. */
const aside = (part: { readonly name: string; readonly connected: boolean }): boolean => !part.connected && part.name !== "Agent work";
/** Never a plain 0 when somebody who may be waiting could not be asked. */
export const waitingWords = (s: { readonly waiting: number; readonly waitingUnknown?: boolean }): string => (!s.waitingUnknown ? String(s.waiting) : s.waiting > 0 ? `${s.waiting}, maybe more` : "not known just now");
export function StatusBar({ status, onPresenting, remote = null }: StatusBarProps): ReactNode {
  if (status === null) {
    return (
      <header className="status-bar" aria-label="Status" role="banner">
        <p role="status">Loading the desk…</p>
      </header>
    );
  }
  // The rulebook is named once, in the top line. The list below skips it so it is not said twice.
  const parts = status.parts.filter((part) => part.name !== "Rules");
  return (
    <header className="status-bar" aria-label="Status" role="banner" data-presenting={status.presenting ? "on" : "off"}>
      <div className="status-line">
        <span className="wordmark">Horizon</span>
        <strong data-field="org">{orgWords(status.org)}</strong>
        {status.setup !== null ? (
          <span className="badge" data-setup={status.setup}>
            Setup: {status.setup}
          </span>
        ) : null}
        <span data-field="rules">{rulebookWords(status.rules)}</span>
        {/* Said only when one is open here: "none open" beside teams whose cases are under way reads as if nothing happened. */}
        {status.openCase ? <span data-field="case">Case: {status.openCase.purpose}</span> : null}
        <span data-field="waiting" className={status.waiting > 0 ? "needs-you" : undefined}>
          Needs you: {waitingWords(status)}
        </span>
      </div>
      <ul className="status-line parts" aria-label="Health of each connected part">
        {parts.filter((part) => !aside(part)).map((part) => (
          <li key={part.name} data-connected={part.connected ? "yes" : "no"}>
            {/* A part that works needs only its name and a dot; one that does not says so in full. */}
            {part.connected ? <><span className="sr-only">{part.words}</span><span aria-hidden="true">{part.words.split(":")[0]}</span></> : part.words}
          </li>
        ))}
        {parts.some(aside) ? (
          <li data-connected="no">
            <details className="settings parts-aside">
              <summary>{parts.filter(aside).length} not connected</summary>
              <div className="settings-body">
                {parts.filter(aside).map((part) => <p key={part.name}>{part.words}</p>)}
                <p className="muted">Your teams work without these.</p>
              </div>
            </details>
          </li>
        ) : null}
      </ul>
      {(status.reconciliation ?? []).map((line) => (
        <p key={line} className="status-line needs-you" data-field="reconciliation" role="status">
          {line}
        </p>
      ))}
      {status.rulebookWarning ? (
        <p className="status-line needs-you" data-field="rulebook-warning" role="status">
          {status.rulebookWarning}
        </p>
      ) : null}
      <div className="status-line">
        <button type="button" role="switch" aria-checked={status.presenting} data-presenting-switch onClick={() => onPresenting(!status.presenting)}>
          Presenting: {status.presenting ? "on" : "off"}
        </button>
        <details className="settings">
          <summary>Settings</summary>
          <div className="settings-body">
            <RemotePanel remote={remote} />
            <p>
              <a href="/desk/setup-guide">Setup guide</a>
            </p>
          </div>
        </details>
      </div>
      {status.keyWarning !== null ? (
        <p role="alert" className="warning" data-key-warning>
          {status.keyWarning}
        </p>
      ) : null}
    </header>
  );
}
