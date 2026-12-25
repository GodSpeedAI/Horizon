/**
 * A person asks a question from their desk, about things on the canvas or for a change to how the desk looks, and the
 * workshop's agent answers. No case is needed: the agent has no tools here, so nothing is done and only words come
 * back. What they propose stays a draft until the person takes it.
 */
import { guarded, type Access } from "./workshop.ts";

/** Runs started here, and no others, can be read back through the desk. */
const OWN = "session:horizon-ask-";
const WAIT_MS = 15_000;

export type WorkshopAnswer =
  /** Workbench has not said yet whether it took the question. Asking again under the same request finds the same run. */
  | { readonly state: "starting" }
  | { readonly state: "writing"; readonly run: string }
  | { readonly state: "written"; readonly text: string }
  | { readonly state: "stopped"; readonly message: string };
const stopped = (message: string): WorkshopAnswer => ({ state: "stopped", message });

/** `request` is the Desk's name for one question. It names the session, so Workbench starts it once however often it is asked. */
export async function askWorkshop(access: Access, words: string, request: string): Promise<WorkshopAnswer> {
  if (access.kind !== "ready") return stopped(access.words);
  const { readRows, startAsk } = access.client;
  if (!readRows || !startAsk) return stopped("This connection to Workbench cannot ask its agent.");
  const rows = (await guarded(readRows("workspaces"), WAIT_MS)) as readonly { readonly key: string }[];
  const workspaceId = rows.flatMap(({ key }) => (key.startsWith("record/") ? [key.slice("record/".length)] : []))[0];
  if (!workspaceId) return stopped("Workbench has no workspace yet. Open a folder there, then ask again.");
  try {
    return { state: "writing", run: await guarded(startAsk({ sessionId: `horizon-ask-${request}`, workspaceId, message: words }), WAIT_MS) };
  } catch (error) {
    if (error instanceof Error && error.message === "__slow__") return { state: "starting" };
    throw error;
  }
}

export async function workshopAnswer(access: Access, run: string): Promise<WorkshopAnswer> {
  if (access.kind !== "ready") return stopped(access.words);
  const found = access.client.readRun ? await guarded(access.client.readRun(run), WAIT_MS) : null;
  if (!found?.correlationId.startsWith(OWN)) return stopped("There is no such request.");
  if (found.waiting) return stopped("The agent asked for something it does not need. Answer it in Workbench, or ask again in other words.");
  if (found.status === "completed") return found.text ? { state: "written", text: found.text } : stopped("The agent gave no answer. Ask again in other words.");
  if (found.status === "failed" || found.status === "cancelled") {
    console.warn("[ask] the run ended:", found.error ?? found.status);
    return stopped("The agent stopped before it answered. Ask again.");
  }
  return { state: "writing", run };
}
