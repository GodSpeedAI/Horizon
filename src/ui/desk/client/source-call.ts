/** One question to `/desk/source/*`. A missing answer is told as such: the same button asks for the same thing again. */
export async function sourceCall<T>(act: "prepare" | "save" | "open", body: unknown): Promise<({ readonly ok: true } & T) | { readonly ok: false; readonly message: string }> {
  try {
    const response = await fetch(`/desk/source/${act}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await response.json()) as ({ ok: true } & T) | { ok: false; message?: string };
    return answer.ok ? answer : { ok: false, message: answer.message || "Horizon could not do that. Try again." };
  } catch {
    return { ok: false, message: act === "save" ? "Horizon did not answer, so the note may or may not be saved. Press the button again: it is never saved twice." : "Horizon did not answer. Try again." };
  }
}
