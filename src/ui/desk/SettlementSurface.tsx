/** @jsxImportSource react */
/**
 * Host wrapper for one run's settlement entry in the inspector (#225, read-only).
 *
 * Shared-contract material renders through the trusted shared renderer (aliased import);
 * the governed badge arrives only via `SurfaceProjection` from the keeper decision outcome.
 * Per-reference resolution states come from the run-bound reader result the server carries
 * beside the envelope. Historical payloads dispatch through the versioned decoder: shared
 * versions render (or show visible unavailable with the historic payload) and legacy Horizon
 * panel documents render read-only through the existing grammar parser, labelled legacy.
 * This wrapper mounts no button and starts no work.
 */
import type { ReactNode } from "react";
import { SurfaceView as SharedSurfaceView, type SurfaceProjection } from "./shared-surface.ts";
import { plainWords, type DeskRefResolution, type DeskSettlement } from "./model.ts";
import { decodeSurfacePayload } from "./settlement-surface.ts";

function RefStates({ references }: { readonly references: readonly DeskRefResolution[] }): ReactNode {
  if (references.length === 0) return null;
  return (
    <ul className="settlement-refs" data-ref-states>
      {references.map((ref) => (
        <li key={ref.key} data-ref-status={ref.status}>
          {ref.status === "resolved"
            ? `${ref.label} — revision ${ref.revision ?? "unknown"}`
            : `${ref.label} unavailable${ref.reason ? ` (${ref.reason})` : ""}`}
        </li>
      ))}
    </ul>
  );
}

const blockText = (block: unknown): string | undefined => {
  if (typeof block !== "object" || block === null) return undefined;
  const record = block as Record<string, unknown>;
  for (const key of ["text", "body", "title", "question", "label"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
};

function HistoricEntry({ entry }: { readonly entry: Extract<DeskSettlement, { state: "historic" }> }): ReactNode {
  const decoded = decodeSurfacePayload(entry.payload);
  if (decoded.kind === "shared") {
    return (
      <div data-settlement data-state="historic" {...(entry.run_id ? { "data-run-id": entry.run_id } : {})}>
        {entry.words ? <p>{plainWords(entry.words)}</p> : null}
        <SharedSurfaceView envelope={entry.payload} />
      </div>
    );
  }
  const lines = decoded.result.ok ? decoded.result.surface.blocks.flatMap((block): string[] => {
    const line = blockText(block);
    return line ? [line] : [];
  }) : [];
  return (
    <div data-settlement data-state="historic-legacy" {...(entry.run_id ? { "data-run-id": entry.run_id } : {})}>
      <p>Read-only legacy surface (Horizon panel format). Shown as recorded; it is not a keeper settlement.</p>
      {entry.words ? <p>{plainWords(entry.words)}</p> : null}
      {decoded.result.ok ? (
        lines.length > 0 ? (
          <ul>
            {lines.map((line, index) => (
              <li key={index}>{plainWords(line)}</li>
            ))}
          </ul>
        ) : (
          <p>Material unavailable — this legacy surface carries no readable text blocks.</p>
        )
      ) : (
        <p>Material unavailable — this legacy surface could not be read.</p>
      )}
      <details>
        <summary>Historical payload</summary>
        <pre>{JSON.stringify(entry.payload ?? null, null, 2)}</pre>
      </details>
    </div>
  );
}

/** One settlement entry, in whichever state the keeper record left it. */
export function SettlementEntry({ entry }: { readonly entry: DeskSettlement }): ReactNode {
  switch (entry.state) {
    case "ok":
    case "last-known": {
      const projection: SurfaceProjection = {
        surface: { label: entry.sourceLabel, ...(entry.badge ? { badge: entry.badge } : {}) },
      };
      return (
        <div data-settlement data-state={entry.state} data-run-id={entry.run_id}>
          {entry.words ? <p>{plainWords(entry.words)}</p> : null}
          <SharedSurfaceView envelope={entry.envelope} projection={projection} />
          <RefStates references={entry.references} />
        </div>
      );
    }
    case "no-decision":
      return (
        <div data-settlement data-state="no-decision" data-run-id={entry.run_id}>
          <p>No settlement decision recorded for this run yet, so there is no disposition to show.</p>
        </div>
      );
    case "unavailable":
      return (
        <div data-settlement data-state="unavailable" {...(entry.run_id ? { "data-run-id": entry.run_id } : {})}>
          <p>{plainWords(entry.words)}</p>
        </div>
      );
    case "historic":
      return <HistoricEntry entry={entry} />;
  }
}
