import { personFetch } from "./person-fetch.ts";

const UNKNOWN = { save: "Horizon did not answer, so the note may or may not be saved. Press the button again: it is never saved twice.", remove: "Horizon did not answer, so the connection may or may not be removed. The board shows what is saved.", place: "Horizon did not answer, so the move may or may not be saved. The board shows what is saved." } as const;

/** One question to `/desk/source/*` or `/desk/board/*`. A missing answer is told as such: the same button asks for the same thing again. */
export async function deskCall<T>(path: "source/prepare" | "source/save" | "source/open" | "board/read" | "board/place" | "connection/save" | "connection/remove" | "disclosure/preview" | "disclosure/send", body: unknown): Promise<({ readonly ok: true } & T) | { readonly ok: false; readonly message: string; readonly refused?: boolean }> {
  try {
    const response = await personFetch(`/desk/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await response.json()) as ({ ok: true } & T) | { ok: false; message?: string };
    return answer.ok ? answer : { ok: false, refused: response.status >= 400 && response.status < 500, message: answer.message || "Horizon could not do that. Try again." };
  } catch {
    return { ok: false, message: (path === "connection/save" ? "Horizon did not answer, so the connection may or may not be saved. The board shows what is saved." : UNKNOWN[path.split("/")[1] as keyof typeof UNKNOWN]) ?? "Horizon did not answer. Try again." };
  }
}
