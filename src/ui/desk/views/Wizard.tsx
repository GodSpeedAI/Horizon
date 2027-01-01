/** @jsxImportSource react */
/**
 * The one first-run wizard (#148): identity and access, model provider, project and world. It orchestrates the passkey
 * enrolment page, the project registry and the case form that already exist; where a step has no backend it says so.
 */
import { useState, type ReactNode } from "react";
import type { WizardStepId, WizardView } from "../wizard-model.ts";

const decBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

const encBase64Url = (buffer: ArrayBuffer): string => {
  let text = "";
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const ERROR_WORDS: Readonly<Record<string, string>> = {
  invalid: "The step could not be read. Nothing was changed.",
  method: "Choose how to sign in.",
  identity_first: "Enrol an operator passkey first. Nothing was changed.",
  choice: "That choice is not offered. Nothing was changed.",
  provider_first: "Choose the model step first. Nothing was changed.",
  project: "That folder could not be attached. Use the full path of a folder that exists. Nothing was changed.",
  too_many: "That would be more decisions than setup allows. Nothing was changed.",
};

export function SetupWizard({ wizard }: { readonly wizard: WizardView }): ReactNode {
  const [enrolStatus, setEnrolStatus] = useState<string | null>(null);
  const [enrolling, setEnrolling] = useState(false);

  const enrolInline = async (): Promise<void> => {
    if (enrolling) return;
    setEnrolling(true);
    try {
      if (typeof window === "undefined" || !("PublicKeyCredential" in window) || !navigator.credentials) {
        setEnrolStatus("Passkeys are not available in this browser.");
        return;
      }
      if (window.location.hostname !== "localhost") {
        const port = window.location.port ? `:${window.location.port}` : "";
        setEnrolStatus(`Open http://localhost${port}/desk to enrol a passkey (localhost RP ID required).`);
        return;
      }
      setEnrolStatus("Preparing…");
      const optionsResponse = await fetch("/desk/passkey/enroll/options", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        credentials: "same-origin",
      });
      const optionsBody = (await optionsResponse.json().catch(() => ({}))) as {
        ticket?: string;
        message?: string;
        options?: {
          challenge: string;
          rp: PublicKeyCredentialRpEntity;
          user: { id: string; name: string; displayName: string };
          pubKeyCredParams: PublicKeyCredentialParameters[];
          authenticatorSelection?: AuthenticatorSelectionCriteria;
          timeout?: number;
        };
      };
      if (optionsResponse.status !== 200 || !optionsBody.options || !optionsBody.ticket) {
        setEnrolStatus(optionsBody.message ?? "Enrolment could not start.");
        return;
      }
      const opts = optionsBody.options;
      setEnrolStatus("Use your passkey to continue.");
      let created: PublicKeyCredential | null;
      try {
        created = (await navigator.credentials.create({
          publicKey: {
            challenge: decBase64Url(opts.challenge),
            rp: opts.rp,
            user: { id: decBase64Url(opts.user.id), name: opts.user.name, displayName: opts.user.displayName },
            pubKeyCredParams: opts.pubKeyCredParams,
            authenticatorSelection: opts.authenticatorSelection,
            attestation: "none",
            timeout: opts.timeout,
          },
        })) as PublicKeyCredential | null;
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        setEnrolStatus(
          name === "NotAllowedError" || name === "AbortError"
            ? "The passkey prompt was closed."
            : "Passkey creation failed in this browser.",
        );
        return;
      }
      if (!created) {
        setEnrolStatus("The passkey prompt was closed.");
        return;
      }
      const att = created.response as AuthenticatorAttestationResponse;
      const send = () => fetch("/desk/passkey/enroll/finish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          ticket: optionsBody.ticket,
          credential: {
            id: created.id,
            rawId: encBase64Url(created.rawId),
            type: created.type,
            response: {
              clientDataJSON: encBase64Url(att.clientDataJSON),
              attestationObject: encBase64Url(att.attestationObject),
            },
          },
        }),
      });
      let finished = await send();
      let finishedBody = (await finished.json().catch(() => ({}))) as { message?: string; code?: string };
      // Adding a passkey waits for the code on the Horizon terminal. The same request is asked again until it is typed.
      for (const end = Date.now() + 110_000; finishedBody.code === "awaiting_local_confirmation" && Date.now() < end; ) {
        setEnrolStatus(finishedBody.message ?? "Type the code on the Horizon terminal.");
        await new Promise((done) => setTimeout(done, 2_000));
        finished = await send();
        finishedBody = (await finished.json().catch(() => ({}))) as { message?: string; code?: string };
      }
      if (finished.status === 200) {
        setEnrolStatus("Operator passkey enrolled.");
        window.location.reload();
      } else {
        setEnrolStatus(finishedBody.message ?? "The passkey could not be registered.");
      }
    } catch {
      setEnrolStatus("Passkey enrolment could not reach the desk server.");
    } finally {
      setEnrolling(false);
    }
  };

  const stateWord = (id: WizardStepId, done: boolean): string => (done ? "Done" : wizard.current === id ? "To do" : "Later");
  return (
    <section id="setup-wizard" aria-labelledby="heading-wizard" className="getting-started" data-wizard-current={wizard.current ?? ""}>
      <div className="row">
        <h2 id="heading-wizard">Set up this desk</h2>
        <form method="post" action="/desk/onboarding/skip" className="row">
          <button type="submit">Skip setup</button>
          <span className="muted">Cases need a configured case-keeper socket; Records need configured record sources or RealityTrace.</span>
        </form>
      </div>
      {wizard.error === null ? null : (
        <p role="alert" className="error" id="wizard-error">
          {ERROR_WORDS[wizard.error] ?? "That step was not accepted."}
        </p>
      )}
      <ol className="steps">
        {wizard.steps.map((step, index) => (
          <li key={step.id} data-step={step.id} data-done={String(step.done)} aria-current={wizard.current === step.id ? "step" : undefined}>
            <p>
              <span className="muted">Step {index + 1} of {wizard.steps.length}</span> <strong>{step.label}</strong> <span className="state-word">{stateWord(step.id, step.done)}</span>
            </p>
            <p>{step.detail}</p>
            {wizard.current === step.id && step.id === "identity" ? (
              <form method="post" action="/desk/wizard/identity" className="case-form">
                {wizard.identityMethod === "headless_bootstrap" ? (
                  <p role="note" data-wizard-host-required>
                    <strong>Action required on the host machine:</strong> run <code>godspeed pair --bootstrap</code> there and open its link before returning here.
                  </p>
                ) : null}
                <fieldset>
                  <legend>How do you sign in?</legend>
                  <label>
                    <input type="radio" name="method" value="loopback_passkey" defaultChecked={wizard.identityMethod !== "headless_bootstrap"} /> A passkey in this browser
                  </label>
                  <label>
                    <input type="radio" name="method" value="headless_bootstrap" defaultChecked={wizard.identityMethod === "headless_bootstrap"} /> A bootstrap link from the host (<code>godspeed pair --bootstrap</code>)
                  </label>
                </fieldset>
                <label>
                  <input type="checkbox" name="tailscale" defaultChecked={wizard.tailscale === true} /> Reach this desk over Tailscale
                </label>
                <div className="row">
                  <button type="submit" className="primary">{wizard.identityMethod === null ? "Save" : "Save again"}</button>
                  {wizard.identityMethod === "loopback_passkey" ? (
                    <button type="button" className="primary" data-wizard-enrol-passkey disabled={enrolling} onClick={() => void enrolInline()}>
                      {enrolling ? "Enrolling…" : "Enrol passkey in this browser"}
                    </button>
                  ) : null}
                </div>
                {enrolStatus !== null ? (
                  <p role="status" data-wizard-enrol-status>
                    {enrolStatus}
                  </p>
                ) : null}
                {wizard.identityMethod === null ? null : (
                  <p>
                    {wizard.identityMethod === "loopback_passkey" ? (
                      <>
                        Enrol a passkey above or on the <a href="/desk/remote">phone control page</a>, then continue.
                      </>
                    ) : (
                      <>No passkey is enrolled yet. Saving here keeps this setting — run the bootstrap command on the host, open its link, then come back.</>
                    )}
                    {wizard.tailscale === true ? (wizard.tailscaleLive ? " Tailscale: this host has a public address." : " Tailscale: this host has no public address yet, so nothing is exposed.") : null}
                  </p>
                )}
              </form>
            ) : null}
            {wizard.current === step.id && step.id === "provider" ? (
              <div className="row">
                {wizard.workbenchProvider !== null ? (
                  <form method="post" action="/desk/wizard/provider" className="case-form">
                    <input type="hidden" name="choice" value="workbench" />
                    <button type="submit" className="primary" data-wizard-use-workbench>
                      Use Workbench provider ({wizard.workbenchProvider.label})
                    </button>
                  </form>
                ) : null}
                <form method="post" action="/desk/wizard/provider" className="case-form">
                  <input type="hidden" name="choice" value="skip_to_inspect" />
                  <button type="submit">Skip to inspect</button>
                </form>
              </div>
            ) : null}
            {wizard.current === step.id && step.id === "project" ? (
              <form method="post" action="/desk/wizard/project" className="case-form">
                <label htmlFor="wizard-path">Project folder</label>
                <div className="row">
                  <input id="wizard-path" name="path" type="text" defaultValue={wizard.suggestedPath} required />
                  <input name="name" type="hidden" value="default" />
                  <button type="submit" className="primary">Attach folder</button>
                </div>
                <p className="muted">
                  A baseline <code>.sea/world.sea</code> is created if the folder has none yet. Active desk world: <code>{wizard.worldRef}</code>.
                </p>
              </form>
            ) : null}
          </li>
        ))}
      </ol>
      {wizard.gaps.length === 0 ? null : (
        <ul className="muted" data-wizard-gaps>
          {wizard.gaps.map((gap) => (
            <li key={gap.step + gap.words} data-gap-step={gap.step}>
              {gap.words}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
