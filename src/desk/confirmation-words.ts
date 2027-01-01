/**
 * The sentence a person reads before they confirm something (desktop dialog, or beside the code on the terminal): the action and
 * the names of what it touches, with a short id only as an extra. It is only what is shown. What the confirmation is bound to is the
 * operation and its parameters (pending-confirmations).
 */

/** The end of an id or digest, to tell two things of the same name apart. */
export const shortId = (id: string): string => id.slice(-8);

const quoted = (text: string): string => `"${text}"`;
const list = (names: readonly string[]): string => names.map(quoted).join(", ");

export function decisionWords(d: { readonly verb: string; readonly title: string; readonly about?: string; readonly reason?: string | null }): string {
  return `${d.verb}: ${quoted(d.title)}${d.about ? ` for ${d.about}` : ""}${d.reason ? `, with the reason ${quoted(d.reason)}` : ""}`;
}

export function startWords(caseTitle: string, steps: readonly string[]): string {
  return `Start the ${steps.length} waiting ${steps.length === 1 ? "step" : "steps"} of the case ${quoted(caseTitle)}: ${list(steps)}`;
}

export function handoffWords(d: { readonly caseTitle: string; readonly agent: boolean; readonly reviewOf?: string | undefined; readonly alsoStarts: readonly string[]; readonly text: string }): string {
  return `Send to the case ${quoted(d.caseTitle)}${d.reviewOf === undefined ? "" : ` as a review of ${quoted(d.reviewOf)}`}${d.agent ? " and give it to an agent" : ""}${d.alsoStarts.length === 0 ? "" : ` (also starts ${list(d.alsoStarts)})`}: ${quoted(d.text)}`;
}

export function sendAgainWords(d: { readonly resend: boolean; readonly text: string; readonly step: string; readonly caseTitle: string }): string {
  return `${d.resend ? "Send again" : "Try again"}: ${quoted(d.text)}, for the step ${quoted(d.step)} of the case ${quoted(d.caseTitle)}`;
}

export function disclosureWords(d: { readonly connection: boolean; readonly caseTitle: string; readonly notes: number; readonly model: string; readonly provider: string; readonly origin: string; readonly question: string }): string {
  const what = d.connection ? "a connection" : d.notes > 0 ? `${d.notes} ${d.notes === 1 ? "note" : "notes"}` : "the previewed items";
  return `Send ${what} from the case ${quoted(d.caseTitle)} to the model ${d.model} (${d.provider}, at ${d.origin}), with the question ${quoted(d.question)}`;
}

export function labelWords(d: { readonly session: string; readonly recordSeq: string; readonly verdict: string; readonly firstFailure: string }): string {
  return `Mark ${d.recordSeq === "" ? "an event" : `record ${d.recordSeq}`} of a recorded agent run as ${quoted(d.verdict)}${d.firstFailure === "" ? "" : `, first failure ${quoted(d.firstFailure)}`} (run ${shortId(d.session)})`;
}

export type PanelChange =
  | { readonly op: "human.answer"; readonly question: string; readonly answer?: string; readonly outcome: string; readonly note: string | null }
  | { readonly op: "human.reassign_owner"; readonly question: string; readonly from: string; readonly to: string }
  | { readonly op: "human.stop_waiting"; readonly step: string }
  | { readonly op: "human.pin"; readonly panel: string; readonly pinned: boolean };

export function panelWords(c: PanelChange): string {
  switch (c.op) {
    case "human.answer": {
      const said = c.outcome === "answered" ? `Answer the question ${quoted(c.question)} with ${quoted(c.answer ?? "")}` : `${c.outcome === "deferred" ? "Put off" : "Cancel"} the question ${quoted(c.question)}`;
      return `${said}${c.note ? `, with the note ${quoted(c.note)}` : ""}`;
    }
    case "human.reassign_owner":
      return `Move the question ${quoted(c.question)} from ${c.from} to ${c.to}`;
    case "human.stop_waiting":
      return `Stop waiting for answers on the step ${quoted(c.step)}`;
    case "human.pin":
      return `${c.pinned ? "Pin" : "Unpin"} the panel ${quoted(c.panel)}`;
  }
}

export function artifactWords(operation: string, params: Readonly<Record<string, unknown>>, name?: string): string {
  const id = String(params.artifact_id ?? "");
  const named = name ? `the artifact ${quoted(name)} (${shortId(id)})` : `the artifact ${id}`;
  if (operation === "artifact.register") return `Register ${quoted(String(params.name ?? ""))}, version ${String(params.version ?? "")}, as an artifact`;
  if (operation === "artifact.advance") return `Move ${name ? `the artifact ${quoted(name)}` : named} from the ${String(params.from)} stage to the ${String(params.to)} stage${name ? ` (${shortId(id)})` : ""}`;
  if (operation === "artifact.attest") return `Attest the identity of ${named}`;
  return `Change ${named}`;
}
