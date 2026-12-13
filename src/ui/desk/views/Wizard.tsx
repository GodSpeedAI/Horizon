/** @jsxImportSource react */
/**
 * The one first-run wizard (#148): identity and access, model provider, project and world. It orchestrates the passkey
 * enrolment page, the project registry and the case form that already exist; where a step has no backend it says so.
 */
import type { ReactNode } from "react";
import type { WizardStepId, WizardView } from "../wizard-model.ts";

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
  const stateWord = (id: WizardStepId, done: boolean): string => (done ? "Done" : wizard.current === id ? "To do" : "Later");
  return (
    <section id="setup-wizard" aria-labelledby="heading-wizard" className="getting-started" data-wizard-current={wizard.current ?? ""}>
      <div className="row">
        <h2 id="heading-wizard">Set up this desk</h2>
        <form method="post" action="/desk/onboarding/skip">
          <button type="submit">Skip setup</button>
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
                <button type="submit">{wizard.identityMethod === null ? "Save" : "Save again"}</button>
                {wizard.identityMethod === null ? null : (
                  <p>
                    {wizard.identityMethod === "loopback_passkey" ? (
                      <>
                        Enrol the passkey on the <a href="/desk/remote">phone control page</a>, then come back.
                      </>
                    ) : (
                      <>Run the bootstrap command on the host, open its link, then come back.</>
                    )}
                    {wizard.tailscale === true ? (wizard.tailscaleLive ? " Tailscale: this host has a public address." : " Tailscale: this host has no public address yet, so nothing is exposed.") : null}
                  </p>
                )}
              </form>
            ) : null}
            {wizard.current === step.id && step.id === "provider" ? (
              <form method="post" action="/desk/wizard/provider" className="case-form">
                <input type="hidden" name="choice" value="skip_to_inspect" />
                <button type="submit">Skip to inspect</button>
              </form>
            ) : null}
            {wizard.current === step.id && step.id === "project" ? (
              <form method="post" action="/desk/wizard/project" className="case-form">
                <label htmlFor="wizard-path">Project folder</label>
                <div className="row">
                  <input id="wizard-path" name="path" type="text" defaultValue={wizard.suggestedPath} required />
                  <input name="name" type="hidden" value="default" />
                  <button type="submit">Attach folder</button>
                </div>
                <p className="muted">The desk reads the world <code>{wizard.worldRef}</code>.</p>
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
