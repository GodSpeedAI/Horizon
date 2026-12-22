// Opening a case is reachable while the setup questions show and after setup is skipped.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HomeState } from "../src/ui/desk/model.ts";
import { stepsOfferCase } from "../src/ui/desk/views/Home.tsx";
import { OpenCaseForm } from "../src/ui/desk/views/OpenCaseForm.tsx";

const home = (over: Record<string, unknown>): HomeState =>
  ({
    onboarding: { visible: true, skipped: false, steps: [{ id: "case", label: "Open a case", detail: "", done: false, fix: null }] },
    wizard: null,
    caseError: null,
    caseErrorText: null,
    caseTemplatesUnavailable: null,
    caseTemplates: [{ template_ref: "t@1", description: "Triage", hasPurpose: false }],
    ...over,
  }) as unknown as HomeState;

test("the first-run steps carry the form only when they show it, so Today shows it otherwise", () => {
  expect(stepsOfferCase(home({}))).toBe(true);
  expect(stepsOfferCase(home({ wizard: { visible: true } }))).toBe(false);
  expect(stepsOfferCase(home({ onboarding: { visible: false, skipped: true, steps: [] } }))).toBe(false);
  const markup = renderToStaticMarkup(createElement(OpenCaseForm, { home: home({}) }));
  expect(markup).toContain('action="/desk/case"');
  expect(markup).toContain("Open case");
});
