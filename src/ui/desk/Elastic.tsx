/** @jsxImportSource react */
/**
 * The conversation above the composer (REQ-DESK-003). It lies over the work, or makes room when pinned on a wide screen.
 * It stays mounted once opened, so what was typed, chosen or read in it is still there the next time.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const KEY = "horizon.conversation";
const STEP = 120;
const LEAST = 200;
interface Shape {
  readonly height: number;
  readonly pinned: boolean;
}
/** Until a person makes it shorter, the conversation takes the whole view: half a card showing above it helps nobody. */
const WHOLE = 10_000;
function keptShape(): Shape {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Shape> | null;
    return { height: typeof kept?.height === "number" && kept.height >= LEAST ? kept.height : WHOLE, pinned: kept?.pinned === true };
  } catch {
    return { height: WHOLE, pinned: false };
  }
}

const Mark = ({ d }: { readonly d: string }) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;

export function Elastic({ open, back: closed, onClose, conversation, children }: { readonly open: boolean; /** Closed to return to the work, not left for another place that takes the focus itself. */ readonly back: boolean; readonly onClose: () => void; readonly conversation: ReactNode; readonly children: ReactNode }): ReactNode {
  const [shape, setShape] = useState(keptShape);
  const [max, setMax] = useState(false);
  const [room, setRoom] = useState(560);
  const [narrow, setNarrow] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const opened = useRef(open);
  opened.current ||= open;
  const from = useRef<HTMLElement | null>(null);

  const change = (next: Shape): void => {
    setShape(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* this session only */
    }
  };
  // How much there is above the composer, measured, so a long draft or a small window never pushes the top out of reach.
  useLayoutEffect(() => {
    const main = box.current?.parentElement;
    if (!open || !main) return;
    const measure = (): void => {
      setNarrow(window.matchMedia("(max-width:60rem)").matches); // as in desk.css: there it cannot be pinned
      const composer = box.current!.lastElementChild as HTMLElement;
      const bar = main.querySelector<HTMLElement>(".cw-switch");
      const top = Math.max(0, bar?.getBoundingClientRect().bottom ?? main.getBoundingClientRect().top);
      setRoom(Math.max(LEAST, Math.min(window.innerHeight, main.getBoundingClientRect().bottom) - composer.offsetHeight - top));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(box.current!.lastElementChild!);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open]);
  // Over the work, it covers it: nothing covered takes a key or a click. To use both at once there is the pin.
  const covers = open && (max || !shape.pinned || narrow);
  useLayoutEffect(() => {
    if (!covers) return undefined;
    const work = [...(box.current?.parentElement?.children ?? [])].filter((one) => one !== box.current && !one.matches(".cw-switch"));
    for (const one of work) one.toggleAttribute("inert", true);
    return () => { for (const one of work) one.toggleAttribute("inert", false); };
  }); // after every drawing: what is beneath may have been replaced meanwhile
  // Back to the control it was opened from. Taken while rendering the opening, before the focus moves.
  const was = useRef(open);
  if (open && !was.current && typeof document !== "undefined") from.current = document.activeElement as HTMLElement | null;
  useEffect(() => {
    if (was.current && !open) {
      setMax(false);
      was.current = open;
      if (!closed) return undefined;
      const back = from.current?.isConnected && from.current !== document.body ? from.current : document.querySelector<HTMLElement>("[data-open-conversation]");
      const frame = requestAnimationFrame(() => (back?.isConnected ? back : document.querySelector<HTMLElement>("[data-open-conversation]"))?.focus());
      return () => cancelAnimationFrame(frame);
    }
    was.current = open;
    return undefined;
  }, [open]);

  const height = max ? room : Math.min(shape.height, room);
  return (
    <div className="elastic" ref={box}>
      {opened.current ? (
        <div id="conversation-sheet" className="sheet" data-open={open} data-pinned={shape.pinned && !max} data-max={max} aria-hidden={!open} inert={!open} style={{ "--sheet": `${height}px` } as CSSProperties}>
          <div className="sheet-tools" role="toolbar" aria-label="Conversation size">
            <button type="button" aria-disabled={max || shape.height >= room} onClick={() => !max && change({ ...shape, height: Math.min(room, shape.height + STEP) })} title="Taller"><Mark d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" /><span className="sr-only">Taller</span></button>
            <button type="button" aria-disabled={max || shape.height <= LEAST} onClick={() => !max && change({ ...shape, height: Math.max(LEAST, Math.min(shape.height, room) - STEP) })} title="Shorter"><Mark d="M8 3.5v9M4.5 9 8 12.5 11.5 9" /><span className="sr-only">Shorter</span></button>
            <button type="button" className="sheet-pin" aria-pressed={shape.pinned} disabled={max} onClick={() => change({ pinned: !shape.pinned, height: !shape.pinned && shape.height >= room ? 420 : shape.height })} title="Pin beside the work"><Mark d="M5.5 2.5h5l-.7 4.2 2.2 2.3H4l2.2-2.3-.7-4.2ZM8 9v4.5" /><span className="sr-only">Pin beside the work</span></button>
            <button type="button" aria-pressed={max} onClick={() => setMax(!max)} title={max ? "Restore" : "Maximize"}><Mark d={max ? "M6.5 3v3.5H3M9.5 13V9.5H13" : "M9.5 3H13v3.5M6.5 13H3V9.5"} /><span className="sr-only">{max ? "Restore" : "Maximize"}</span></button>
            <button type="button" data-close-conversation onClick={onClose} title="Close the conversation"><Mark d="m4 4 8 8M12 4l-8 8" /><span className="sr-only">Close the conversation</span></button>
          </div>
          {conversation}
        </div>
      ) : null}
      {children}
    </div>
  );
}
