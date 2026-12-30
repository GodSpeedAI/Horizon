/** @jsxImportSource react */
/** The one form that opens a case. Shown in the first-run steps, and on Today whenever those are not there. */
import { useState, type ReactNode } from "react";

import { plainWords, type HomeState } from "../model.ts";

const CASE_ERROR: Readonly<Record<string, string>> = {
  empty: "The case cannot be blank.",
  too_long: "Keep the case to 200 characters or fewer.",
  template_required: "Choose a kind of case.",
  template_unknown: "That kind of case is not offered. Choose one from the list.",
  keeper_unavailable: "The case keeper is not set up here, so no case can be opened. Nothing was changed.",
  no_templates: "No case templates available, so no case can be opened. Nothing was changed.",
  preflight: "The case cannot be opened yet:",
  refused: "The case keeper refused this case. Nothing was changed.",
  stale: "This changed after you looked at it, so nothing was done. Look at the new version and decide again.",
  unreachable: "The case keeper could not be reached, so no case was opened.",
  purpose_not_taken: "This kind of case takes no purpose line, so your words would not be kept. Nothing was opened.",
  no_purpose_template: "No case template offered here takes a purpose line, so the purpose cannot be recorded. Nothing was changed.",
};

export function OpenCaseForm({ home }: { readonly home: HomeState }): ReactNode {
  const [typed, setTyped] = useState("");
  // The kind of case is an explicit choice; the first offered kind is only the form's starting point.
  const templates = home.caseTemplates ?? [];
  const [templateRef, setTemplateRef] = useState(templates[0]?.template_ref ?? "");
  const selected = templates.find((t) => t.template_ref === templateRef) ?? templates[0] ?? null;
  const purposeDisabled = selected === null || !selected.hasPurpose;
  const caseOpenUnavailable = home.caseTemplatesUnavailable ?? null;
  const errorWords = home.caseErrorText ?? (home.caseError === null ? null : (CASE_ERROR[home.caseError] ?? "The case was not opened."));
  return (
    <form method="post" action="/desk/case" className="case-form">
    {caseOpenUnavailable === null ? null : (
      <p id="case-templates-unavailable" role="alert" className="error">
        {plainWords(caseOpenUnavailable)}
        {/not set up/i.test(caseOpenUnavailable) ? <> <a href="/desk#getting-started">Finish Step 1 (Identity and access)</a> to connect it.</> : null}
      </p>
    )}
    <label htmlFor="case-template">Kind of case</label>
    <div className="row">
      <select id="case-template" name="template_ref" required disabled={templates.length === 0} value={selected?.template_ref ?? ""} onChange={(event) => setTemplateRef(event.target.value)}>
        {templates.map((t) => (
          <option key={t.template_ref} value={t.template_ref}>
            {plainWords(t.description ?? t.template_ref)}
          </option>
        ))}
      </select>
    </div>
    <label htmlFor="case-purpose">What are you trying to move forward?</label>
    <div className="row">
      <input id="case-purpose" name="purpose" type="text" maxLength={200} required={!purposeDisabled} disabled={purposeDisabled} value={typed} onChange={(event) => setTyped(event.target.value)} aria-describedby={purposeDisabled ? "case-purpose-hint" : home.caseError ? "case-error" : undefined} />
      <button type="submit" disabled={templates.length === 0 || caseOpenUnavailable !== null}>
        Open case
      </button>
    </div>
    {purposeDisabled && selected !== null ? (
      <p id="case-purpose-hint" className={typed.trim() === "" ? "muted" : "error"} role={typed.trim() === "" ? undefined : "alert"}>
        This kind of case does not take a purpose line; the case is named by its kind.
        {typed.trim() === "" ? "" : " What you typed will not be kept. Choose another kind to keep it."}
      </p>
    ) : null}
    {home.caseError === null ? null : (
      <p id="case-error" role="alert" className="error">
        {errorWords}
      </p>
    )}
    </form>
  );
}
