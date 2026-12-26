import type { OrganizationView } from "../../../capabilities/organization.ts";
export type { OrganizationView };
export interface Listed { readonly id: string; readonly title: string; readonly origin: string; readonly synthetic: boolean; readonly approved: string | null; readonly at: string }
export type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly message: string };
const LOST = "Horizon did not answer. Nothing you see here was lost; press the button again.";
async function answer<T>(send: Promise<Response>): Promise<Answer<T>> {
  try {
    const response = await send;
    if (response.status === 403) return { ok: false, message: "This is hidden while you present." };
    const body = (await response.json()) as Answer<T>;
    return body.ok ? body : { ok: false, message: body.message || LOST };
  } catch { return { ok: false, message: LOST }; }
}
export const ask = <T,>(query = ""): Promise<Answer<T>> => answer(fetch(`/desk/organization${query}`, { cache: "no-store" }));
export const change = (body: Record<string, unknown>, place = ""): Promise<Answer<{ organization: OrganizationView }>> => answer(fetch(`/desk/organization${place}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

/** The most Horizon takes in one question to the workshop's agent. */
const ASK_BYTES = 64 * 1024;
/** A second reading by the workshop's agent. It has no tools; only its quotes count, and those are checked again on the server. */
export async function readWithAgent(organization: string, still: () => boolean): Promise<Answer<{ reading: unknown }>> {
  const words = await ask<{ words: string }>(`?id=${encodeURIComponent(organization)}&ask=reading`);
  if (!words.ok) return words;
  const request = crypto.randomUUID(), body = JSON.stringify({ words: words.words, request });
  if (new TextEncoder().encode(body).length > ASK_BYTES) return { ok: false, message: "These documents are too long for the agent to read in one go. The first reading was kept." };
  const send = () => fetch("/desk/ask", { method: "POST", headers: { "content-type": "application/json" }, body });
  try {
    let now = (await (await send()).json()) as { state: string; run?: string; text?: string; message?: string };
    for (let n = 0; n < 120 && still(); n++) {
      if (now.state === "stopped") return { ok: false, message: now.message ?? LOST };
      if (now.state === "written") {
        const text = now.text ?? "", from = text.indexOf("{"), to = text.lastIndexOf("}");
        try { return { ok: true, reading: JSON.parse(text.slice(from, to + 1)) as unknown }; } catch { return { ok: false, message: "The agent did not answer in a form that can be checked. The first reading was kept." }; }
      }
      await new Promise((done) => setTimeout(done, 1500));
      now = (await (now.state === "starting" ? await send() : await fetch(`/desk/ask?run=${encodeURIComponent(now.run ?? "")}`)).json()) as typeof now;
    }
    return { ok: false, message: "The agent took too long. The first reading was kept." };
  } catch { return { ok: false, message: LOST }; }
}
