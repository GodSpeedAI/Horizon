// Pages that ask for something only a person may do have to keep what they asked for while the person confirms it.
import { afterEach, describe, expect, test } from "bun:test";
import { afterAgain } from "../src/ui/desk/AgentRun.tsx";
import { change } from "../src/ui/desk/organization/client.ts";
import { remotePanelPage } from "../src/remote/panel.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("sending again, while it waits for the person", () => {
  test("the preview stays offered, so Confirm can be pressed again", () => {
    for (const code of ["awaiting_local_confirmation", "passkey_closed", "proof_refused"]) {
      expect(afterAgain({ ok: false, code, message: "wait" }, "p1").confirm).toBe("p1");
    }
    expect(afterAgain({ ok: false, message: "That preview is gone." }, "p1").confirm).toBeUndefined();
    expect(afterAgain({ ok: true, message: "Sent." }, "p1").confirm).toBeUndefined();
    expect(afterAgain({ ok: true, message: "This would send it.", preview_id: "p2" }).confirm).toBe("p2");
  });
});

describe("an organization change that is refused", () => {
  const answering = (body: unknown) => {
    globalThis.fetch = (async () => Response.json(body, { status: 403 })) as unknown as typeof fetch;
  };

  test("a refused passkey confirmation says so", async () => {
    answering({ ok: false, code: "proof_refused", message: "Press the button again." });
    expect(await change({ op: "x" })).toEqual({ ok: false, message: "Press the button again." });
  });

  test("while presenting it still says it is hidden", async () => {
    answering({ ok: false, message: "nope" });
    expect(await change({ op: "x" })).toEqual({ ok: false, message: "This is hidden while you present." });
  });

  test("the routes answer 403 with no body while presenting", async () => {
    globalThis.fetch = (async () => new Response(null, { status: 403 })) as unknown as typeof fetch;
    expect(await change({ op: "x" })).toEqual({ ok: false, message: "This is hidden while you present." });
  });
});

describe("enrolling a passkey on the phone control page", () => {
  test("the same registration is sent again until the terminal code is typed", async () => {
    const html = remotePanelPage({ status: { state: "off", generation: 0, expires_at: null, device: null, public_url: null, reachable: "not_checked" }, link: null, nonce: "n", now: 0 });
    const script = /<script type="module" nonce="n">([\s\S]*?)<\/script>/.exec(html)![1]!;
    let press: () => Promise<void> = async () => undefined;
    const said: string[] = [];
    const elements: Record<string, unknown> = {
      "enrol-passkey": { addEventListener: (_: string, run: () => Promise<void>) => (press = run) },
      "enrol-result": { set textContent(words: string) { said.push(words); } },
    };
    const document = { getElementById: (id: string) => elements[id] ?? null };
    let created = 0;
    const navigator = { credentials: { create: async () => (created++, { id: "c", rawId: new ArrayBuffer(1), type: "public-key", response: { clientDataJSON: new ArrayBuffer(1), attestationObject: new ArrayBuffer(1) } }) } };
    const finishes: string[] = [];
    const fetch = async (url: string, init: { body: string }) => {
      if (url.endsWith("/options")) return Response.json({ ticket: "t1", options: { challenge: "AA", rp: {}, user: { id: "AA", name: "n", displayName: "n" }, pubKeyCredParams: [] } });
      finishes.push(init.body);
      return finishes.length < 2 ? Response.json({ code: "awaiting_local_confirmation", message: "Type the code." }, { status: 409 }) : Response.json({ ok: true });
    };
    class EventSource { addEventListener(): void {} }
    const now = (run: () => void): void => queueMicrotask(run);
    new Function("document", "window", "navigator", "fetch", "EventSource", "setTimeout", "location", script)(document, { PublicKeyCredential: true }, navigator, fetch, EventSource, now, { reload() {} });
    await press();
    expect([created, finishes.length]).toEqual([1, 2]);
    expect(finishes[1]).toBe(finishes[0]!);
    expect(said).toContain("Type the code.");
    expect(said.at(-1)).toBe("Operator passkey enrolled.");
  });
});
