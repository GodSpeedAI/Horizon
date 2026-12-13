/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProposalQueue } from "../src/ui/apps/proposals.ts";
import { SandboxedApp, type SandboxedAppProps } from "../src/ui/apps/SandboxedApp.tsx";
import { START, type UiState } from "../src/ui/desk/attention.ts";
import { buildDecide } from "../src/ui/desk/decide-build.ts";
import { Desk } from "../src/ui/desk/Desk.tsx";
import { deskState } from "./support/desk-fixture.ts";
import { quietIo } from "./support/desk-io.ts";

const app = (over: Partial<SandboxedAppProps> = {}): SandboxedAppProps => ({
  appId: "app-1",
  title: "Notes board",
  html: "<p id=x>hi</p><script>document.cookie</script>",
  requestedDomains: [],
  grantedDomains: [],
  getSnapshot: () => ({}),
  queue: new ProposalQueue(),
  ...over,
});
const iframeTag = (html: string): string => /<iframe[^>]*>/.exec(html)![0];
const decode = (s: string): string => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

describe("sandboxed app rendering (#146 AC2; server-rendered, no browser)", () => {
  test("iframe has sandbox=allow-scripts, never allow-same-origin, and no src/allow attributes that widen it", () => {
    const tag = iframeTag(renderToStaticMarkup(<SandboxedApp {...app()} />));
    expect(tag).toContain('sandbox="allow-scripts"');
    expect(tag).not.toContain("allow-same-origin");
    expect(tag).not.toMatch(/\ssrc=/);
    expect(tag).not.toMatch(/\sallow=/);
    expect(tag).toContain('referrerPolicy="no-referrer"'.replace("referrerPolicy", "referrerpolicy"));
  });
  test("srcdoc carries connect-src 'none' by default and a nonce that is fresh per mount", () => {
    const a = decode(iframeTag(renderToStaticMarkup(<SandboxedApp {...app()} />)));
    const b = decode(iframeTag(renderToStaticMarkup(<SandboxedApp {...app()} />)));
    expect(a).toContain("connect-src 'none'");
    const nonce = (s: string) => /var N=&?"?([0-9a-f]{32})|N="([0-9a-f]{32})"/.exec(s)!.slice(1).find(Boolean)!;
    expect(nonce(a)).not.toBe(nonce(b));
  });
  test("an installed allowlist opens only the granted, requested origin", () => {
    const html = decode(iframeTag(renderToStaticMarkup(<SandboxedApp {...app({ requestedDomains: ["api.example.com"], grantedDomains: ["api.example.com"] })} />)));
    expect(html).toContain("connect-src https://api.example.com;");
  });
  test("the desk shows apps in Today, Explore and Work, and no iframe when there are none", () => {
    for (const view of ["today", "explore", "work"] as const) {
      const ui: UiState = { ...START, view, data: deskState({}) } as UiState;
      const withApp = renderToStaticMarkup(<Desk ui={ui} dispatch={() => undefined} io={quietIo()} apps={[app()]} />);
      expect(withApp).toContain('sandbox="allow-scripts"');
      const without = renderToStaticMarkup(<Desk ui={ui} dispatch={() => undefined} io={quietIo()} />);
      expect(without).not.toContain("<iframe");
    }
  });
});

describe("proposeAction reaches Decide only (#146 AC3)", () => {
  const proposal = { proposal_id: "m1:p1", app_id: "app-1", action: "case.open", params: { title: "x" }, rationale: "because", requested_at: "2026-12-12T10:00:00Z" };
  const decide = () => buildDecide({ inbox: { state: "not_configured" }, moves: [], caseApprovals: { kind: "none" }, holds: new Map(), appProposals: [proposal] });
  test("a queued proposal becomes a Decide card that cannot be accepted or rejected yet (fail closed)", () => {
    const cards = decide().cards;
    const card = cards.find((c) => c.kind === "app_proposal")!;
    expect(card.id).toBe("app_proposal:m1:p1");
    expect(card.blocked).toMatch(/can only be held/);
    expect(card.facts.join(" ")).toContain("Nothing has run");
    expect(card.preview.records).toEqual([]);
  });
  test("the desk renders it in Decide", () => {
    const ui: UiState = { ...START, view: "decide", data: deskState({ decide: decide() }) } as UiState;
    const html = renderToStaticMarkup(<Desk ui={ui} dispatch={() => undefined} io={quietIo()} />);
    expect(html).toContain("A generated app asks: case.open");
  });
  test("no proposals, no cards", () => {
    expect(buildDecide({ inbox: { state: "not_configured" }, moves: [], caseApprovals: { kind: "none" }, holds: new Map() }).cards.filter((c) => c.kind === "app_proposal")).toHaveLength(0);
  });
});
