import type { WorkView } from "../../../capabilities/organization-work.ts";
import type { OrganizationView } from "../../../capabilities/organization.ts";
export type { OrganizationView };
import { personFetch } from "../client/person-fetch.ts";
export interface Listed { readonly id: string; readonly title: string; readonly origin: string; readonly synthetic: boolean; readonly approved: string | null; readonly at: string }
export type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly message: string };
const LOST = "Horizon did not answer. Nothing you see here was lost; press the button again.";
async function answer<T>(send: Promise<Response>): Promise<Answer<T>> {
  try {
    const response = await send;
    // A refused passkey confirmation says what to do next; any other 403, with a body or none, is the desk hiding things while presenting.
    const body = (await response.json().catch((error: unknown) => { if (response.status !== 403) throw error; return {}; })) as Answer<T> & { readonly code?: string };
    if (response.status === 403 && body.code !== "proof_refused") return { ok: false, message: "This is hidden while you present." };
    return body.ok ? body : { ok: false, message: body.message || LOST };
  } catch { return { ok: false, message: LOST }; }
}
export const ask = <T,>(query = ""): Promise<Answer<T>> => answer(fetch(`/desk/organization${query}`, { cache: "no-store" }));
export const change = (body: Record<string, unknown>, place = ""): Promise<Answer<{ organization: OrganizationView }>> => answer(personFetch(`/desk/organization${place}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

/** The most Horizon takes in one question to the workshop's agent. */
const ASK_BYTES = 64 * 1024;
/** A second reading by the workshop's agent. It has no tools; only its quotes count, and those are checked again on the server. */
export async function readWithAgent(organization: string, still: () => boolean): Promise<Answer<{ reading: unknown }>> {
  const words = await ask<{ words: string }>(`?id=${encodeURIComponent(organization)}&ask=reading`);
  if (!words.ok) return words;
  const got = await askAgent(words.words, still);
  return got.ok ? { ok: true, reading: got.answer } : { ok: false, message: `${got.message} The first reading was kept.` };
}
/** One question to the workshop's agent, whose answer is one JSON object. What it says is checked where it is used. */
export async function askAgent(words: string, still: () => boolean): Promise<Answer<{ answer: unknown }>> {
  const request = crypto.randomUUID(), body = JSON.stringify({ words, request });
  if (new TextEncoder().encode(body).length > ASK_BYTES) return { ok: false, message: "This is too long for the agent to read in one go." };
  const send = () => fetch("/desk/ask", { method: "POST", headers: { "content-type": "application/json" }, body });
  try {
    let now = (await (await send()).json()) as { state: string; run?: string; text?: string; message?: string };
    for (let n = 0; n < 120 && still(); n++) {
      if (now.state === "stopped") return { ok: false, message: now.message ?? LOST };
      if (now.state === "written") {
        const text = now.text ?? "", from = text.indexOf("{"), to = text.lastIndexOf("}");
        try { return { ok: true, answer: JSON.parse(text.slice(from, to + 1)) as unknown }; } catch { return { ok: false, message: "The agent did not answer in a form that can be checked." }; }
      }
      await new Promise((done) => setTimeout(done, 1500));
      now = (await (now.state === "starting" ? await send() : await fetch(`/desk/ask?run=${encodeURIComponent(now.run ?? "")}`)).json()) as typeof now;
    }
    return { ok: false, message: "The agent took too long." };
  } catch { return { ok: false, message: LOST }; }
}

export const waitsForCode = (message: string): boolean => /^Confirm this on/.test(message);
/** A code in Horizon's terminal is good for a few minutes. This asks again for less than that, so it never calls up a new one. */
const CODE_MS = 100_000, ASK_AGAIN_MS = 1500;
/**
 * Sends the same request again until the person has typed its code in the terminal, so they need not come back and press the
 * button twice. The server lets it through only once that code was typed there. Null: they stopped waiting, or time ran out.
 */
export async function untilConfirmed<T extends { readonly ok: boolean; readonly message?: string }>(send: () => Promise<T>, still: () => boolean): Promise<T | null> {
  for (const end = Date.now() + CODE_MS; Date.now() < end; ) {
    await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
    if (!still()) return null;
    const got = await send();
    if (got.ok || !waitsForCode(got.message ?? "")) return got;
  }
  return null;
}
/** What is said while a code is awaited. The server's own words ask for a second press, which `untilConfirmed` makes needless. */
export const waitWords = (message: string): string => {
  const updated = message.replace("Then press the button again. Nothing was changed yet.", "It goes on by itself then. Nothing was changed yet.");
  if (updated.includes("horizon-terminal") || !waitsForCode(updated)) return updated;
  return updated.replace("Confirm this on the Horizon terminal:", "Confirm this on the attached Horizon terminal (return to your already-running horizon-terminal window, or the terminal where Horizon was started):");
};
export type Work = Answer<{ readonly work?: WorkView; readonly organization?: OrganizationView }>;
export const changeWork = (body: Record<string, unknown>): Promise<Work> => change(body, "/work") as unknown as Promise<Work>;
/** Sends a change and, when it needs a code, says so and goes on once the code was typed. */
export async function changeWithCode(body: Record<string, unknown>, waiting: (words: string) => void, still: () => boolean): Promise<Work> {
  // Someone who has left asks for nothing more, so no code is put on the terminal for them.
  if (!still()) return { ok: false, message: "Nothing was changed." };
  const first = await changeWork(body);
  if (first.ok || !waitsForCode(first.message)) return first;
  waiting(waitWords(first.message));
  return (await untilConfirmed(() => changeWork(body), still)) ?? { ok: false, message: "The code was not typed, so nothing was changed. Press the button to try again." };
}
/**
 * Writes a standing responsibility down and starts it: one thing to the person, who has read it. It stays a proposal when
 * another already looks after the same, because then there is something left to decide.
 */
export async function startDuty(at: { readonly id: string; readonly institution: string }, terms: Record<string, unknown>, waiting: (words: string) => void, still: () => boolean): Promise<{ readonly state: "started" | "proposed" | "refused"; readonly message: string; readonly duty: string | null; readonly work: WorkView | null }> {
  const made = await changeWork({ op: "duty", ...at, terms });
  if (!made.ok) return { state: "refused", message: made.message, duty: null, work: null };
  const mine = made.work?.duties?.filter((d) => d.institutionId === at.institution && d.status === "proposed" && d.terms.title === terms.title).toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0], work = made.work ?? null;
  if (!mine?.digest) return { state: "proposed", message: "Written down. Read it over, then start it.", duty: mine?.mandateId ?? null, work };
  if (!still()) return { state: "proposed", message: "Written down, but not started.", duty: mine.mandateId, work };
  if (mine.overlaps.length > 0) return { state: "proposed", message: "Written down, but not started: another responsibility looks after the same. Settle that first.", duty: mine.mandateId, work };
  const started = await changeWithCode({ op: "start_duty", ...at, duty: mine.mandateId, digest: mine.digest, alongside: false }, waiting, still);
  return started.ok ? { state: "started", message: "Started.", duty: mine.mandateId, work: started.work ?? work } : { state: "proposed", message: `${started.message} It is kept as a proposal.`, duty: mine.mandateId, work };
}
