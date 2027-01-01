/**
 * A request the person has to prove is theirs (src/desk/person-proof.ts). When the server answers with a passkey challenge,
 * the browser asks for the passkey and the same request is sent once more with the assertion. Any other answer is returned as
 * it is, including the one that says to type a code on the Horizon terminal.
 */
const PROOF_HEADER = "x-horizon-person-proof";

const fromB64url = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const toB64url = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

interface Challenge {
  readonly code?: string;
  readonly pending_id?: string;
  readonly options?: { readonly challenge: string; readonly rpId: string; readonly allowCredentials: readonly { readonly id: string }[]; readonly timeout?: number };
}

const closed = (): Response => Response.json({ ok: false, code: "passkey_closed", message: "The passkey prompt was closed, so nothing was done. Press the button again." }, { status: 409 });

export async function personFetch(url: string, init: RequestInit): Promise<Response> {
  const first = await fetch(url, init);
  if (first.status !== 409) return first;
  const asked = (await first.clone().json().catch(() => null)) as Challenge | null;
  if (asked?.code !== "passkey_required" || asked.options === undefined) return first;
  const { options } = asked;
  let proof: string;
  try {
    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: fromB64url(options.challenge),
        rpId: options.rpId,
        allowCredentials: options.allowCredentials.map((c) => ({ type: "public-key" as const, id: fromB64url(c.id) })),
        userVerification: "required",
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      },
    })) as PublicKeyCredential | null;
    if (credential === null) return closed();
    const signed = credential.response as AuthenticatorAssertionResponse;
    proof = JSON.stringify({
      pending_id: asked.pending_id,
      credential: {
        id: credential.id,
        rawId: toB64url(credential.rawId),
        type: credential.type,
        response: { clientDataJSON: toB64url(signed.clientDataJSON), authenticatorData: toB64url(signed.authenticatorData), signature: toB64url(signed.signature) },
      },
    });
  } catch {
    return closed();
  }
  return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [PROOF_HEADER]: proof } });
}
