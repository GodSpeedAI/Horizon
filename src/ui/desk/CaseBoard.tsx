/** @jsxImportSource react */
/**
 * The case as a place to work (REQ-DESK-001, REQ-DESK-002): its notes in three columns, moved by pointer or by keyboard.
 * A move is a preview until it is dropped. The item worked on here and the one shown in Details are two things.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { BOARD_COLUMNS, spotOf, type Board, type BoardItem, type Spot } from "../../domain/arrangement.ts";

type Answer = { readonly ok: true; readonly board: Board } | { readonly ok: false; readonly message: string; /** Horizon decided against it; without this there was only no answer. */ readonly refused?: boolean };
export interface BoardIo {
  readonly read: (caseRef: string) => Promise<Answer>;
  readonly place: (move: { readonly case_ref: string; readonly note_id: string; readonly column: number | null; readonly index: number; readonly expected_rev: number }) => Promise<Answer>;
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

export function CaseBoard({ caseRef, io, details, onDetails, onLeave }: { readonly caseRef: string; readonly io: BoardIo; readonly details: string | null; readonly onDetails: (noteId: string | null) => void; readonly onLeave: () => void }): ReactNode {
  const [board, setBoard] = useState<Board | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [message, say] = useState("");
  const [gone, setGone] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<string | null>(null);
  const dragging = useRef<{ readonly id: string; readonly x: number; readonly y: number; readonly pointer: number; moved: boolean } | null>(null);
  // What later events need to see as it is now.
  const live = useRef({ board, move, details, onDetails, busy: false, asked: 0, reading: 0, open: true, restored: false });
  live.current.board = board;
  live.current.move = move;
  live.current.details = details;
  live.current.onDetails = onDetails;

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
      setBoard(null);
      setMove(null);
      setGone(answer.message);
      return;
    }
    setGone(null);
    setBoard(answer.board);
  }, [caseRef, io]);

  useEffect(() => {
    live.current.open = true;
    void load();
    const timer = setInterval(() => void load(), 3_000);
    return () => {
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
      if (area.current) area.current.scrollTop = kept.scroll;
      select(kept.selected);
    } else keepPlace({ owner: board.owner, case_ref: caseRef, scroll: 0, selected: null });
  }, [board, caseRef]);
  const remember = (chosen: string | null): void => {
    if (board !== null) keepPlace({ owner: board.owner, case_ref: caseRef, scroll: area.current?.scrollTop ?? 0, selected: chosen });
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
    setMove(null);
    live.current.busy = true;
    live.current.asked += 1;
    const answer = await io.place({ case_ref: caseRef, note_id, column: to?.column ?? null, index: to?.index ?? 0, expected_rev: rev });
    live.current.busy = false;
    if (!live.current.open) return;
    if (!answer.ok) {
      say(answer.message);
      if (live.current.move === null) focusAfter.current = note_id;
      await load();
      return;
    }
    // Another note may be on its way by now: this answer takes neither its focus nor its words.
    const free = live.current.move === null;
    if (free) focusAfter.current = note_id;
    if (free && to !== null) choose(note_id);
    if (free) say(to === null ? "Taken off the board. The note itself is unchanged." : `Placed in column ${to.column + 1}, position ${to.index + 1}.`);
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
    } else if (event.key === "m" && begin(item, "keys") !== null) say("Moving. Arrow keys choose the place, Enter places it, Escape cancels.");
    else return;
    event.preventDefault();
    event.stopPropagation();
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
    if (event.button !== 0 || !item.available || (event.target as HTMLElement).closest("[data-board-off]")) return;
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

  const card = (item: BoardItem): ReactNode => (
    <article className="board-card" data-moving={move?.note_id === item.note_id ? "yes" : undefined} data-selected={selected === item.note_id ? "yes" : undefined}
      onPointerDown={(event) => onDown(event, item)} onPointerMove={(event) => onMove(event, item)} onPointerUp={(event) => onUp(event, item)} onPointerCancel={() => { if (dragging.current?.moved) cancel(); dragging.current = null; }}>
      <button type="button" className="board-open" data-board-item={item.note_id} aria-pressed={selected === item.note_id} aria-describedby="board-help" dir="auto"
        onKeyDown={(event) => onKey(event, item)}
        onFocus={() => { if (selected !== item.note_id) choose(item.note_id); }}
        onClick={() => { if (dragging.current?.moved || move !== null) return; choose(item.note_id); if (item.available) onDetails(item.note_id); }}>
        {firstLine(item)}
        {item.available && item.has_source ? <span className="muted"> · has a source</span> : null}
        {details === item.note_id ? <span className="muted"> · in Details</span> : null}
      </button>
      {spotOf(board.columns, item.note_id) !== null ? (
        <button type="button" data-board-off className="board-off" aria-label={`Take off the board: ${firstLine(item)}`} onClick={() => void commit(item.note_id, null, board.rev)}>×</button>
      ) : (
        <button type="button" data-board-off className="board-off" aria-label={`Place in column 1: ${firstLine(item)}`} onClick={() => void commit(item.note_id, { column: 0, index: board.columns[0]!.length }, board.rev)}>+</button>
      )}
    </article>
  );
  const items = new Map([...board.items, ...board.waiting].map((item) => [item.note_id, item]));
  const marker = <li key="here" className="board-here" aria-hidden="true">Goes here</li>;
  return (
    <section className="board" aria-label={`Case ${board.title}`} data-board-rev={board.rev}>
      <header className="board-head">
        <h1 id="view-heading" tabIndex={-1} dir="auto">{board.title}</h1>
        <button type="button" onClick={onLeave}>Back to the desk</button>
      </header>
      <p id="board-help" className="muted">Drag a note, or press M on it and use the arrow keys. Enter opens it in Details.</p>
      <p role="status" className="board-said">{message}</p>
      <div className="board-area" ref={area} onScroll={() => remember(selected)}>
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
