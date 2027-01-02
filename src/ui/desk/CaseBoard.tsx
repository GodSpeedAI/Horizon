/** @jsxImportSource react */
/**
 * The case as a place to work (REQ-DESK-001, REQ-DESK-002): its notes in three columns, moved by pointer or by keyboard.
 * A move is a preview until it is dropped. The item worked on here and the one shown in Details are two things.
 */
import type { ConnectionView } from "../../domain/connection.ts";
import { BOARD_CHANGED, ConnectForm, summaryOf, type ConnectionWish } from "./Connection.tsx";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { BOARD_COLUMNS, spotOf, type Board, type BoardItem, type Spot } from "../../domain/arrangement.ts";

type Answer = { readonly ok: true; readonly board: Board } | { readonly ok: false; readonly message: string; /** Horizon decided against it; without this there was only no answer. */ readonly refused?: boolean };
export interface BoardIo {
  readonly read: (caseRef: string) => Promise<Answer>;
  readonly place: (move: { readonly case_ref: string; readonly note_id: string; readonly column: number | null; readonly index: number; readonly expected_rev: number }) => Promise<Answer>;
  readonly connect: (wish: ConnectionWish) => Promise<{ readonly ok: true; readonly connection: ConnectionView } | { readonly ok: false; readonly message: string }>;
  readonly disconnect: (which: { readonly case_ref: string; readonly connection_id: string; readonly expected_rev: number }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
}

/** Kept in this browser only: where the person was on the board. */
interface Place {
  readonly owner: string;
  readonly case_ref: string;
  readonly scroll: number;
  readonly selected: string | null;
}
const PLACE_KEY = "horizon.desk.board";
export function lastPlace(): Place | null {
  try {
    const kept = JSON.parse(localStorage.getItem(PLACE_KEY) ?? "null") as Place | null;
    return kept !== null && typeof kept.case_ref === "string" && typeof kept.owner === "string" ? kept : null;
  } catch {
    return null;
  }
}
export function keepPlace(place: Place | null): void {
  try {
    if (place === null) localStorage.removeItem(PLACE_KEY);
    else localStorage.setItem(PLACE_KEY, JSON.stringify(place));
  } catch {
    /* this session only */
  }
}

interface Move {
  readonly note_id: string;
  readonly to: Spot;
  /** The revision the person saw when the move began: a newer one is never moved over. */
  readonly rev: number;
  readonly by: "keys" | "pointer";
}

const firstLine = (item: BoardItem): string => (item.available ? (item.words.split("\n").find((line) => line.trim() !== "") ?? "Note").slice(0, 80) : "Not available");
const itemElement = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-board-item="${CSS.escape(id)}"]`);

export function CaseBoard({ caseRef, io, details, onDetails, onLeave, connection, onConnection }: { readonly connection: ConnectionView | null; readonly onConnection: (view: ConnectionView | null) => void;  readonly caseRef: string; readonly io: BoardIo; readonly details: string | null; readonly onDetails: (noteId: string | null) => void; readonly onLeave: () => void }): ReactNode {
  const [board, setBoard] = useState<Board | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [message, say] = useState("");
  /** Two items being chosen for a connection. Nothing of it is stored before it is saved. */
  const [linking, link] = useState<{ readonly first: string; readonly second: string | null } | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  /** The place to go back to, and how far the board could go so far. It can be too short at first. Ends when it is reached or the person does anything. */
  const returning = useRef<{ readonly to: number; at: number | null } | null>(null);
  const focusAfter = useRef<string | null>(null);
  const dragging = useRef<{ readonly id: string; readonly x: number; readonly y: number; readonly pointer: number; moved: boolean } | null>(null);
  // What later events need to see as it is now.
  const live = useRef({ board, move, details, onDetails, connection, onConnection, busy: false, asked: 0, reading: 0, open: true, restored: false });
  live.current.board = board;
  live.current.move = move;
  live.current.details = details;
  live.current.onDetails = onDetails;
  live.current.connection = connection;
  live.current.onConnection = onConnection;

  const load = useCallback(async (): Promise<void> => {
    // One reading at a time: a slow answer is waited for, not replaced by the next question. Only a move makes it out of date.
    if (live.current.busy || (live.current.reading !== 0 && live.current.reading === live.current.asked)) return;
    const asked = ++live.current.asked;
    live.current.reading = asked;
    const answer = await io.read(caseRef);
    if (live.current.reading === asked) live.current.reading = 0;
    // Late: another question was asked since, or the person has left this case.
    if (!live.current.open || asked !== live.current.asked) return;
    if (!answer.ok && answer.refused !== true) {
      say("Horizon does not answer. This is the board as it was last read.");
      return;
    }
    if (!answer.ok) {
      // The words leave the whole screen, not only the board.
      const { details: shown, onDetails: show, board: last } = live.current;
      if (shown !== null && last !== null && [...last.items, ...last.waiting].some((item) => item.note_id === shown)) show(null);
      if (live.current.connection !== null) live.current.onConnection(null);
      setBoard(null);
      setMove(null);
      setGone(answer.message);
      return;
    }
    setGone(null);
    setBoard(answer.board);
    const inDetails = live.current.connection;
    if (inDetails !== null) {
      const now = answer.board.connections.find((one) => one.connection_id === inDetails.connection_id) ?? null;
      if (JSON.stringify(now) !== JSON.stringify(inDetails)) live.current.onConnection(now);
    }
  }, [caseRef, io]);

  useEffect(() => {
    live.current.open = true;
    void load();
    const timer = setInterval(() => void load(), 3_000);
    // What is being read now may be from before the change: it no longer counts.
    const changed = (): void => {
      live.current.asked += 1;
      void load();
    };
    window.addEventListener(BOARD_CHANGED, changed);
    return () => {
      window.removeEventListener(BOARD_CHANGED, changed);
      live.current.open = false;
      clearInterval(timer);
    };
  }, [load]);

  // Where the person was, once, when their own board has come. Another person's place is not theirs.
  useLayoutEffect(() => {
    if (board === null || live.current.restored) return;
    live.current.restored = true;
    const kept = lastPlace();
    if (kept !== null && kept.owner === board.owner && kept.case_ref === caseRef) {
      returning.current = { to: kept.scroll, at: null };
      select(kept.selected);
    } else keepPlace({ owner: board.owner, case_ref: caseRef, scroll: 0, selected: null });
  }, [board, caseRef]);
  const remember = (chosen: string | null): void => {
    if (board !== null) keepPlace({ owner: board.owner, case_ref: caseRef, scroll: area.current?.scrollTop ?? 0, selected: chosen });
  };
  /** The place is the person's now: where the board is, is where they are. */
  const stay = (): void => {
    if (returning.current === null) return;
    returning.current = null;
    remember(selected);
  };
  /** Somebody else than this code moved the board. Only the browser moves it up to its end, when it gets shorter. */
  const wentElsewhere = (el: HTMLDivElement): boolean => {
    const at = returning.current?.at ?? null;
    return at !== null && Math.abs(el.scrollTop - at) >= 1 && !(el.scrollTop < at && el.scrollHeight - el.clientHeight - el.scrollTop < 1);
  };
  const goBack = (): void => {
    const el = area.current, back = returning.current;
    if (el === null || back === null) return;
    if (wentElsewhere(el)) return stay();
    el.scrollTop = back.to;
    back.at = el.scrollTop;
    if (Math.abs(el.scrollTop - back.to) < 1) returning.current = null;
  };
  const latest = useRef({ goBack, stay });
  latest.current = { goBack, stay };
  useLayoutEffect(goBack);
  const here = board !== null;
  useEffect(() => {
    const el = area.current;
    if (!here || el === null || returning.current === null) return;
    const acts = ["pointerdown", "wheel", "keydown", "touchstart"] as const;
    const end = (): void => {
      grown.disconnect();
      for (const act of acts) window.removeEventListener(act, acted, true);
    };
    const grown = new ResizeObserver(() => { latest.current.goBack(); if (returning.current === null) end(); });
    const acted = (): void => { latest.current.stay(); end(); };
    for (const one of [el, ...el.children]) grown.observe(one);
    for (const act of acts) window.addEventListener(act, acted, { capture: true, passive: true });
    return end;
  }, [here]);
  const scrolled = (): void => {
    if (returning.current === null) remember(selected);
    else if (area.current !== null && wentElsewhere(area.current)) stay();
  };
  const choose = (id: string): void => {
    select(id);
    remember(id);
  };

  // Before the screen is painted, so the new board is never there without its focus.
  // An update from elsewhere may put the note being moved in another column: the element is a new one there.
  useLayoutEffect(() => {
    const now = live.current.move;
    if (board === null || now === null) return;
    const element = itemElement(now.note_id);
    if (element === null) {
      setMove(null);
      dragging.current = null;
      say("That note is no longer on this case. Nothing was moved.");
      document.getElementById("view-heading")?.focus();
    } else if (now.by === "keys") {
      if (document.activeElement === document.body) element.focus();
    } else if (dragging.current !== null && element.closest(".board-card")?.hasPointerCapture(dragging.current.pointer) !== true) {
      setMove(null);
      dragging.current = null;
      say("That note was moved on another screen. Nothing was moved here.");
    }
  }, [board]);
  useLayoutEffect(() => {
    if (focusAfter.current === null) return;
    const element = itemElement(focusAfter.current) ?? document.getElementById("view-heading");
    focusAfter.current = null;
    element?.focus();
    element?.scrollIntoView({ block: "nearest" });
  }, [board]);

  const commit = async (note_id: string, to: Spot | null, rev: number): Promise<void> => {
    // One after the other: two answers under way could arrive in the wrong order. What is being moved stays in the hand.
    if (live.current.busy) {
      if (live.current.move?.by === "pointer") setMove(null); // it was let go already
      return say("The move before this one is still being saved. Try again in a moment.");
    }
    setMove(null);
    live.current.busy = true;
    live.current.asked += 1;
    const answer = await io.place({ case_ref: caseRef, note_id, column: to?.column ?? null, index: to?.index ?? 0, expected_rev: rev });
    live.current.busy = false;
    if (!live.current.open) return;
    if (!answer.ok) {
      say(answer.message);
      if (live.current.move === null && (document.activeElement === document.body || document.activeElement?.closest(".board"))) focusAfter.current = note_id;
      await load();
      return;
    }
    // Another note may be on its way by now: this answer takes neither its focus nor its words.
    const at = document.activeElement;
    const free = live.current.move === null && (at === null || at === document.body || at.closest(".board") !== null);
    if (free) focusAfter.current = note_id;
    if (free && to !== null) choose(note_id);
    if (live.current.move === null) say(to === null ? "Taken off the board. The note itself is unchanged." : `Placed in column ${to.column + 1}, position ${to.index + 1}.`);
    setBoard(answer.board);
  };

  const others = (columns: Board["columns"], id: string, column: number): number => columns[column]!.filter((other) => other !== id).length;
  const step = (current: Move, key: string): void => {
    if (board === null) return;
    const { column, index } = current.to;
    const next = key === "ArrowLeft" ? Math.max(0, column - 1) : key === "ArrowRight" ? Math.min(BOARD_COLUMNS - 1, column + 1) : column;
    const last = others(board.columns, current.note_id, next);
    const to = { column: next, index: Math.min(last, Math.max(0, index + (key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0))) };
    setMove({ ...current, to });
    say(`Column ${to.column + 1}, position ${to.index + 1} of ${last + 1}. Enter places it, Escape cancels.`);
  };
  const cancel = (): void => {
    setMove(null);
    dragging.current = null;
    say("Move cancelled. Nothing was changed.");
  };
  const begin = (item: BoardItem, by: Move["by"]): Move | null => {
    if (board === null || !item.available) return null;
    const started: Move = { note_id: item.note_id, to: spotOf(board.columns, item.note_id) ?? { column: 0, index: board.columns[0]!.length }, rev: board.rev, by };
    choose(item.note_id);
    setMove(started);
    return started;
  };

  // Escape ends a drag wherever the focus is.
  useEffect(() => {
    if (move?.by !== "pointer") return;
    const stop = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [move?.by]);

  const onKey = (event: KeyboardEvent<HTMLElement>, item: BoardItem): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (move !== null && move.by === "keys" && move.note_id === item.note_id) {
      if (event.key.startsWith("Arrow")) step(move, event.key);
      else if (event.key === "Enter" || event.key === " ") void commit(move.note_id, move.to, move.rev);
      else if (event.key === "Escape") cancel();
      else if (event.key !== "Tab") return;
    } else if (event.key === "Escape" && linking !== null) stopLinking();
    else if (event.key === "c" && item.available) startLinking(item.note_id);
    else if (event.key === "m" && linking === null && begin(item, "keys") !== null) say("Moving. Arrow keys choose the place, Enter places it, Escape cancels.");
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const startLinking = (id: string): void => {
    if (linking !== null) return say("Finish or cancel the connection you are making first.");
    link({ first: id, second: null });
    say("Connecting. Choose the second item with a click or Enter. Escape cancels.");
    itemElement(id)?.focus();
  };
  const stopLinking = (): void => {
    const first = linking?.first;
    link(null);
    say("Nothing was connected.");
    if (first !== undefined) itemElement(first)?.focus();
  };
  /** True when the choice of an item belongs to the connection being made. */
  const linksTo = (item: BoardItem): boolean => {
    if (linking === null || linking.second !== null) return false;
    if (item.available && item.note_id !== linking.first) link({ ...linking, second: item.note_id });
    else say("Choose another item for the second one. Escape cancels.");
    return true;
  };

  /** The place under the pointer: the column it is over, above the first card whose middle is below it. */
  const spotAt = (id: string, x: number, y: number): Spot | null => {
    for (const element of document.querySelectorAll<HTMLElement>("[data-board-column]")) {
      const box = element.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
      const cards = [...element.querySelectorAll<HTMLElement>("[data-board-item]")].filter((card) => card.dataset.boardItem !== id);
      const below = cards.findIndex((card) => { const own = card.getBoundingClientRect(); return y < own.top + own.height / 2; });
      return { column: Number(element.dataset.boardColumn), index: below === -1 ? cards.length : below };
    }
    return null;
  };
  const onDown = (event: PointerEvent<HTMLElement>, item: BoardItem): void => {
    if (event.button !== 0 || !item.available || (event.target as HTMLElement).closest("[data-board-off], [data-board-connect]")) return;
    dragging.current = { id: item.note_id, x: event.clientX, y: event.clientY, pointer: event.pointerId, moved: false };
  };
  const onMove = (event: PointerEvent<HTMLElement>, item: BoardItem): void => {
    const drag = dragging.current;
    if (drag === null || drag.id !== item.note_id || drag.pointer !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      if (begin(item, "pointer") === null) return;
    }
    const to = spotAt(item.note_id, event.clientX, event.clientY);
    setMove((current) => (current === null || to === null ? current : { ...current, to }));
  };
  const onUp = (event: PointerEvent<HTMLElement>, item: BoardItem): void => {
    const drag = dragging.current;
    if (drag === null || drag.id !== item.note_id) return;
    if (!drag.moved) {
      dragging.current = null;
      return;
    }
    const to = spotAt(item.note_id, event.clientX, event.clientY);
    const current = live.current.move;
    // Let go outside every column: nothing was chosen.
    if (to === null || current === null) cancel();
    else void commit(item.note_id, to, current.rev);
    setTimeout(() => { dragging.current = null; }, 0); // after the click that ends a drag, which opens nothing
  };

  if (gone !== null) {
    return (
      <section className="board" aria-label="Case">
        <h1 id="view-heading" tabIndex={-1}>This case is not available</h1>
        <p role="status">{gone}</p>
        <button type="button" onClick={onLeave}>Back to the desk</button>
      </section>
    );
  }
  if (board === null) return <section className="board" aria-label="Case"><p role="status">{message === "" ? "Opening the case…" : "Horizon does not answer. This case opens as soon as it does."}</p></section>;

  const all = [...board.items, ...board.waiting];
  const linked = (id: string): number => board.connections.filter((one) => one.first.note_id === id || one.second.note_id === id).length;
  const card = (item: BoardItem): ReactNode => (
    <article className="board-card" data-moving={move?.note_id === item.note_id ? "yes" : undefined} data-selected={selected === item.note_id ? "yes" : undefined}
      onPointerDown={(event) => onDown(event, item)} onPointerMove={(event) => onMove(event, item)} onPointerUp={(event) => onUp(event, item)} onPointerCancel={() => { if (dragging.current?.moved) cancel(); dragging.current = null; }}>
      <button type="button" className="board-open" data-board-item={item.note_id} aria-pressed={selected === item.note_id} aria-describedby="board-help" dir="auto"
        onKeyDown={(event) => onKey(event, item)}
        onFocus={() => { if (selected !== item.note_id) choose(item.note_id); }}
        onClick={() => { if (dragging.current?.moved || move !== null || linksTo(item)) return; choose(item.note_id); if (item.available) onDetails(item.note_id); }}>
        {firstLine(item)}
        {item.available && item.has_source ? <span className="muted"> · has a source</span> : null}
        {details === item.note_id ? <span className="muted"> · in Details</span> : null}
        {linked(item.note_id) > 0 ? <span className="muted"> · {linked(item.note_id)} connected</span> : null}
        {linking?.first === item.note_id ? <span className="muted"> · first item</span> : null}
      </button>
      {item.available ? <button type="button" data-board-connect className="board-off" aria-label={`Connect: ${firstLine(item)}`} title="Connect to another item" onClick={() => startLinking(item.note_id)}>⇄</button> : null}
      {spotOf(board.columns, item.note_id) !== null ? (
        <button type="button" data-board-off className="board-off" aria-label={`Take off the board: ${firstLine(item)}`} onClick={() => void commit(item.note_id, null, board.rev)}>×</button>
      ) : (
        <button type="button" data-board-off className="board-off" aria-label={`Place in column 1: ${firstLine(item)}`} onClick={() => void commit(item.note_id, { column: 0, index: board.columns[0]!.length }, board.rev)}>+</button>
      )}
    </article>
  );
  const items = new Map(all.map((item) => [item.note_id, item]));
  const marker = <li key="here" className="board-here" aria-hidden="true">Goes here</li>;
  return (
    <section className="board" aria-label={`Case ${board.title}`} data-board-rev={board.rev}>
      <header className="board-head">
        <h1 id="view-heading" tabIndex={-1} dir="auto">{board.title}</h1>
        <button type="button" onClick={onLeave}>Back to the desk</button>
      </header>
      <p id="board-help" className="muted">Drag a note, or press M on it and use the arrow keys. Enter opens it in Details. C connects it to another.</p>
      <p role="status" className="board-said">{message}</p>
      {linking !== null && linking.second !== null ? (
        <ConnectForm key={`${linking.first} ${linking.second}`} caseRef={caseRef} first={items.get(linking.first)} second={items.get(linking.second)} io={io} onCancel={stopLinking} onDone={(view) => { link(null); say("Connected."); onConnection(view); window.dispatchEvent(new Event(BOARD_CHANGED)); }} />
      ) : null}
      {board.connections.length > 0 ? (
        <section className="board-connections" aria-label="Connections">
          <h2>Connections</h2>
          <ul>
            {board.connections.map((one) => (
              <li key={one.connection_id}>
                <button type="button" data-connection={one.connection_id} aria-pressed={connection?.connection_id === one.connection_id} onClick={() => onConnection(one)}>
                  <span dir="auto">{one.first.title}</span> — <strong dir="auto">{one.label}</strong> — <span dir="auto">{one.second.title}</span>
                </button>{" "}
                <span className="muted">{summaryOf(one)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="board-area" ref={area} onScroll={scrolled}>
        {board.waiting.length > 0 ? (
          <section className="board-waiting" aria-label="Notes on this case, not placed">
            <h2>Not placed</h2>
            <ul>{board.waiting.map((item) => <li key={item.note_id}>{card(item)}</li>)}</ul>
          </section>
        ) : null}
        <div className="board-columns">
          {board.columns.map((ids, column) => {
            const shown = move === null ? ids : ids.filter((id) => id !== move.note_id);
            const here = move !== null && move.to.column === column ? move.to.index : -1;
            // The moved card stays where it was until it is dropped, so it keeps the focus and the pointer.
            let seen = 0;
            return (
              <section key={column} data-board-column={column} aria-label={`Column ${column + 1}`}>
                <ul>
                  {ids.flatMap((id) => {
                    const at = move?.note_id === id ? -2 : seen++;
                    return [...(at === here ? [marker] : []), <li key={id}>{card(items.get(id) ?? { note_id: id, available: false })}</li>];
                  })}
                  {here === shown.length ? marker : null}
                  {ids.length === 0 && here === -1 ? <li className="empty">Empty</li> : null}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    </section>
  );
}
