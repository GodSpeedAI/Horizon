/** How the desk puts a question to the workshop's agent, and says how it is going. */

export type AskReply = { readonly state: string; readonly run?: string; readonly text?: string; readonly message?: string; readonly unsure?: boolean };

/**
 * `ids` keeps each question's name until there is a definite end. Asking the same words again after a lost or late
 * reply then finds the run already started, never a second one.
 */
export async function askAgent(words: string, ids: Map<string, string>, slow: () => void, pause = 1500, send: typeof fetch = fetch): Promise<AskReply | null> {
  const request = ids.get(words) ?? crypto.randomUUID();
  ids.set(words, request);
  const read = async (r: Response): Promise<AskReply> => ({ ...((await r.json()) as AskReply), unsure: !r.ok });
  const post = () => send("/desk/ask", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ words, request }) }).then(read).catch(() => null);
  let answer = await post();
  for (let n = 0; (answer?.state === "writing" || answer?.state === "starting") && n < 150; n++) {
    if (n === 20) slow();
    await new Promise((go) => setTimeout(go, pause));
    answer = answer.state === "starting" ? await post() : await send(`/desk/ask?run=${encodeURIComponent(answer.run ?? "")}`, { credentials: "same-origin" }).then(read).catch(() => null);
  }
  if (answer && !answer.unsure && (answer.state === "written" || answer.state === "stopped")) ids.delete(words);
  return answer;
}

/** Only the newest question says how it is going. An older one still delivers its answer, but changes no words. */
export function statusLine(show: (words: string) => void, rest = 6000): (first: string) => (words: string, passing?: boolean) => void {
  let turn = 0, timer: ReturnType<typeof setTimeout> | undefined;
  return (first) => {
    const mine = ++turn;
    clearTimeout(timer);
    show(first);
    return (words, passing = false) => {
      if (mine !== turn) return;
      show(words);
      if (passing) timer = setTimeout(() => show(""), rest);
    };
  };
}
