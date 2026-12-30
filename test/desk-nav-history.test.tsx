import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { START, deskReducer as reduce } from "../src/ui/desk/attention.ts";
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

  test("waitWords explains how to pull up Horizon's terminal while keeping waitsForCode matching", () => {
    const legacy = "Confirm this on the Horizon terminal: type the code it shows. Then press the button again. Nothing was changed yet.";
    const shown = waitWords(legacy);
    expect(waitsForCode(shown)).toBe(true);
    expect(shown).toContain("horizon-terminal");
    expect(shown).toContain("It goes on by itself then.");
  });
});
