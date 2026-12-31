import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { START, deskReducer as reduce, type UiState } from "../src/ui/desk/attention.ts";
import { Nav } from "../src/ui/desk/Nav.tsx";
import { waitWords, waitsForCode } from "../src/ui/desk/organization/client.ts";

describe("Desk Back/Forward view history and terminal confirmation copy", () => {
  test("nav-back and nav-forward move through visited views and drop forward branch on new navigation", () => {
    let ui = START;
    expect(ui.view).toBe("today");
    expect(ui.viewIndex).toBe(0);

    ui = reduce(ui, { type: "view", view: "decide" });
    ui = reduce(ui, { type: "view", view: "organization" });
    expect(ui.view).toBe("organization");
    expect(ui.viewIndex).toBe(2);

    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("decide");
    expect(ui.viewIndex).toBe(1);

    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("today");
    expect(ui.viewIndex).toBe(0);

    // Going back past start is a no-op.
    expect(reduce(ui, { type: "nav-back" })).toBe(ui);

    ui = reduce(ui, { type: "nav-forward" });
    expect(ui.view).toBe("decide");
    expect(ui.viewIndex).toBe(1);

    // Navigating to a new view trims the old forward branch.
    ui = reduce(ui, { type: "view", view: "work" });
    expect(ui.view).toBe("work");
    expect(ui.viewHistory?.map((h) => h.view)).toEqual(["today", "decide", "work"]);
    expect(reduce(ui, { type: "nav-forward" })).toBe(ui);
  });

  test("Nav renders Back and Forward buttons with accurate disabled state", () => {
    const startHtml = renderToStaticMarkup(<Nav ui={START} data={null} dispatch={() => {}} />);
    expect(startHtml).toContain('data-nav="back"');
    expect(startHtml).toContain('data-nav="forward"');
    expect(startHtml).toMatch(/data-nav="back"[^>]*disabled/);
    expect(startHtml).toMatch(/data-nav="forward"[^>]*disabled/);

    const moved = reduce(START, { type: "view", view: "decide" });
    const back = reduce(moved, { type: "nav-back" });
    const movedHtml = renderToStaticMarkup(<Nav ui={moved} data={null} dispatch={() => {}} />);
    const backHtml = renderToStaticMarkup(<Nav ui={back} data={null} dispatch={() => {}} />);
    expect(movedHtml).not.toMatch(/data-nav="back"[^>]*disabled/);
    expect(movedHtml).toMatch(/data-nav="forward"[^>]*disabled/);
    expect(backHtml).toMatch(/data-nav="back"[^>]*disabled/);
    expect(backHtml).not.toMatch(/data-nav="forward"[^>]*disabled/);
  });

  test("waitWords explains how to return to Horizon's attached terminal while keeping waitsForCode matching", () => {
    const legacy = "Confirm this on the Horizon terminal: type the code it shows. Then press the button again. Nothing was changed yet.";
    const shown = waitWords(legacy);
    expect(waitsForCode(shown)).toBe(true);
    expect(shown).toContain("already-running horizon-terminal");
    expect(shown).not.toContain("run horizon-terminal");
    expect(shown).toContain("It goes on by itself then.");

    const attached = "Confirm this on the Horizon terminal (return to your already-running horizon-terminal window, or the terminal where Horizon was started; starting a new horizon-terminal replaces it and requires pressing the button again): type the code it shows. Then press the button again. Nothing was changed yet.";
    const shownAttached = waitWords(attached);
    expect(waitsForCode(shownAttached)).toBe(true);
    expect(shownAttached).toContain("already-running horizon-terminal");
    expect(shownAttached).toContain("starting a new horizon-terminal replaces it");
    expect(shownAttached).toContain("It goes on by itself then.");

    const noTerminal = "Horizon has no terminal attached yet, so nothing was changed. Run horizon-terminal on the machine Horizon runs on, then press the button again.";
    expect(waitsForCode(noTerminal)).toBe(false);
    expect(waitWords(noTerminal)).toBe(noTerminal);
  });

  test("closing Conversation synchronizes history and Back/Forward preserves Conversation beneath state", () => {
    // Today -> Decide -> Conversation -> close -> Back should go directly to Today (not repeat Decide).
    let ui = START;
    ui = reduce(ui, { type: "view", view: "decide" });
    ui = reduce(ui, { type: "view", view: "conversation" });
    ui = reduce(ui, { type: "close-conversation" });
    expect(ui.view).toBe("decide");
    expect(ui.viewIndex).toBe(1);
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("today");
    expect(ui.viewIndex).toBe(0);

    // Explore -> Conversation -> Decide -> Back (to Conversation) -> close should return to Explore.
    let exp: UiState = { ...START, view: "explore", viewHistory: [{ view: "explore", day: null, board: null }], viewIndex: 0 };
    exp = reduce(exp, { type: "view", view: "conversation" });
    exp = reduce(exp, { type: "view", view: "decide" });
    exp = reduce(exp, { type: "nav-back" });
    expect(exp.view).toBe("conversation");
    exp = reduce(exp, { type: "close-conversation" });
    expect(exp.view).toBe("explore");
    expect(exp.viewIndex).toBe(0);
    // And Back from Explore at startup is a no-op.
    expect(reduce(exp, { type: "nav-back" })).toBe(exp);
  });

  test("nav-back returns to a non-Today startup view seeded into viewHistory", () => {
    let ui: UiState = { ...START, view: "decide", board: null, viewHistory: [{ view: "decide", day: null, board: null }], viewIndex: 0 };
    ui = reduce(ui, { type: "view", view: "work" });
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("decide");
    expect(ui.viewIndex).toBe(0);
  });

  test("VER-1-13: find, propose, board, and conversation transitions all record view history", () => {
    let ui = START;
    ui = reduce(ui, { type: "find", q: "budget" });
    expect(ui.view).toBe("explore");
    expect(ui.viewHistory?.map((h) => h.view)).toEqual(["today", "explore"]);
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("today");
    ui = reduce(ui, { type: "nav-forward" });
    expect(ui.view).toBe("explore");

    // Proposal transition records Decide so Back returns directly to Explore.
    ui = reduce(ui, { type: "propose", cardId: "nonexistent", on: { kind: "case", ref: "case:1" } as never, words: "proposed" });
    expect(ui.view).toBe("decide");
    expect(ui.viewHistory?.map((h) => h.view)).toEqual(["today", "explore", "decide"]);
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("explore");
    ui = reduce(ui, { type: "nav-forward" });
    expect(ui.view).toBe("decide");

    // Board and conversation transitions stay ordered with the same history stack.
    ui = reduce(ui, { type: "board", case_ref: "case:1" });
    expect(ui.board).toBe("case:1");
    ui = reduce(ui, { type: "view", view: "conversation" });
    expect(ui.view).toBe("conversation");
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("decide");
    expect(ui.board).toBe("case:1");
    ui = reduce(ui, { type: "nav-back" });
    expect(ui.view).toBe("decide");
    expect(ui.board).toBeNull();
  });
});
