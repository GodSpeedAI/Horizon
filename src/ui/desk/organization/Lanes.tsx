/** @jsxImportSource react */
/**
 * The organization at work: departments and their roles down the side, the work moving to the right. A line is a
 * hand-off, a dashed line back is a check. Every step is a button that opens what it rests on.
 */
import { useId, type ReactNode } from "react";
import type { Institution } from "../../../domain/organization/manifest.ts";
import { condition, personName, readable } from "./words.ts";

const COL = 178, ROW = 66, SIDE = 204, W = 146, H = 46;

export function lanesOf(institution: Institution) {
  const steps = institution.interactions, byId = new Map(steps.map((s) => [s.id, s])), depth = new Map<string, number>();
  const deep = (id: string, path: ReadonlySet<string>): number => {
    const known = depth.get(id);
    if (known !== undefined || path.has(id)) return known ?? 0;
    const s = byId.get(id), d = s ? Math.max(0, ...s.after.filter((a) => byId.has(a)).map((a) => 1 + deep(a, new Set([...path, id])))) : 0;
    depth.set(id, d);
    return d;
  };
  steps.forEach((s) => deep(s.id, new Set()));
  const unitOf = (role: string): string => institution.units.find((u) => u.roles.includes(role))?.name ?? "";
  const first = (role: string): number => Math.min(99, ...steps.filter((s) => s.performed_by === role).map((s) => depth.get(s.id)!));
  const units = [...new Set(institution.roles.map((r) => unitOf(r.name)))].map((unit) => ({ unit, roles: institution.roles.map((r) => r.name).filter((r) => unitOf(r) === unit).sort((a, b) => first(a) - first(b)) }))
    .sort((a, b) => Math.min(...a.roles.map(first)) - Math.min(...b.roles.map(first)));
  // A step nobody is named for, or one naming a role that is not there, still has to be seen.
  const known = new Set(institution.roles.map((r) => r.name)), roleOf = (s: Institution["interactions"][number]): string => (s.performed_by && known.has(s.performed_by) ? s.performed_by : "");
  if (steps.some((s) => roleOf(s) === "")) units.push({ unit: "", roles: [""] });
  let y = 0;
  const place = new Map<string, { x: number; y: number }>(), lanes: { role: string; unit: string; y: number; height: number; firstOfUnit: boolean }[] = [];
  for (const { unit, roles } of units) roles.forEach((role, n) => {
    const mine = steps.filter((s) => roleOf(s) === role), used = new Map<number, number>();
    for (const s of mine) { const d = depth.get(s.id)!, row = used.get(d) ?? 0; used.set(d, row + 1); place.set(s.id, { x: SIDE + d * COL, y: y + row * ROW }); }
    const height = Math.max(1, ...used.values()) * ROW;
    lanes.push({ role, unit, y, height, firstOfUnit: n === 0 });
    y += height;
  });
  return { lanes, place, width: SIDE + (Math.max(0, ...depth.values()) + 1) * COL, height: y };
}

export function Lanes({ institution, selected, onSelect, mark, label }: { readonly institution: Institution; readonly selected: string | null; readonly onSelect: (step: string) => void; readonly mark?: (step: string) => { readonly tone: "ok" | "bad" | "wait" | "new"; readonly words: string } | null; readonly label: string }): ReactNode {
  // Two drawings can be on one page, so each names its own arrow head.
  const arrow = `org-arrow-${useId().replace(/\W/g, "")}`;
  const { lanes, place, width, height } = lanesOf(institution);
  const at = (id: string) => place.get(id);
  return (
    <div className="org-lanes" role="group" aria-label={label} tabIndex={0}>
      <div style={{ width, height, position: "relative" }}>
        {lanes.map((l) => (
          <div key={l.role} className="org-lane" data-first={l.firstOfUnit} style={{ top: l.y, height: l.height }}>
            <p>{l.role && l.firstOfUnit && <span>{personName(l.unit) || "No department"}</span>}<b>{personName(l.role) || "Nobody yet"}</b></p>
          </div>
        ))}
        <svg width={width} height={height} aria-hidden="true">
          <defs><marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" /></marker></defs>
          {institution.interactions.flatMap((s) => s.after.map((a) => {
            const from = at(a), to = at(s.id);
            if (!from || !to) return null;
            const x1 = from.x + W, y1 = from.y + ROW / 2, x2 = to.x, y2 = to.y + ROW / 2, bend = Math.max(14, (x2 - x1) / 2);
            return <path key={`${a}>${s.id}`} data-check={s.reviews === a} data-on={selected === a || selected === s.id} d={`M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2 - 2} ${y2}`} markerEnd={`url(#${arrow})`} />;
          }))}
        </svg>
        {institution.interactions.map((s) => {
          const p = at(s.id), m = mark?.(s.id) ?? null;
          return p && (
            <button key={s.id} type="button" className="org-step" data-basis={s.basis} data-kind={s.kind} data-tone={m?.tone} aria-pressed={selected === s.id} style={{ left: p.x, top: p.y + (ROW - H) / 2, width: W, height: H }} onClick={() => onSelect(s.id)}>
              <span>{readable(s.id)}</span>
              {(m || s.when || s.requires_person) && <small>{m ? m.words : [s.when && `if ${condition(s.when)}`, s.requires_person && "a person"].filter(Boolean).join(", ")}</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
