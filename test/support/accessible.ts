/**
 * What a screen owes a person who does not use a pointer or does not see it well, checked in the running page: names, labels,
 * one heading order, readable contrast, room for a finger, nothing cut off, and a focus that shows. It needs no library, and
 * it is a floor and not a study with people.
 */
import type { Page } from "playwright-core";

export interface Fault { readonly rule: "name" | "duplicate id" | "heading order" | "contrast" | "too small" | "too wide" | "focus"; readonly what: string }
/** Everything wrong under `within`, or nothing. */
export async function faults(page: Page, within: string): Promise<readonly Fault[]> {
  return page.evaluate((within) => {
    const root = document.querySelector(within), found: { rule: string; what: string }[] = [];
    if (!root) return [{ rule: "name", what: `nothing at ${within}` }] as never;
    const shown = (e: Element): boolean => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (e as HTMLElement).checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
    const say = (e: Element): string => `<${e.tagName.toLowerCase()}${e.className && typeof e.className === "string" ? `.${e.className.split(" ")[0]}` : ""}> ${(e.textContent ?? "").trim().slice(0, 50)}`;
    const named = (e: Element): string => (e.getAttribute("aria-label") ?? "") || (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent ?? "" : "")).join(" ").trim() || [...((e as HTMLInputElement).labels ?? [])].map((l) => l.textContent).join(" ").trim() || (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? "" : (e.textContent ?? "").trim()) || (e.getAttribute("title") ?? "");
    for (const e of root.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"]')) if (shown(e) && !named(e).trim()) found.push({ rule: "name", what: say(e) });
    for (const e of root.querySelectorAll('[role="region"], section')) if (shown(e) && e.hasAttribute("aria-labelledby") && !named(e)) found.push({ rule: "name", what: say(e) });
    const ids = new Map<string, number>(); for (const e of document.querySelectorAll("[id]")) ids.set(e.id, (ids.get(e.id) ?? 0) + 1);
    for (const [id, n] of ids) if (n > 1) found.push({ rule: "duplicate id", what: id });
    let level = 0; for (const h of root.querySelectorAll("h1, h2, h3, h4")) if (shown(h)) { const at = Number(h.tagName[1]); if (level && at > level + 1) found.push({ rule: "heading order", what: say(h) }); level = at; }
    const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): [number, number, number, number] => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = "#000"; paint.fillStyle = c; paint.fillRect(0, 0, 1, 1); const d = paint.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
    const over = (a: number[], b: number[]): number[] => [0, 1, 2].map((n) => a[n]! * a[3]! + b[n]! * (1 - a[3]!)).concat(1);
    const behind = (e: Element | null): number[] => { const stack: number[][] = []; for (let at = e; at; at = at.parentElement) { const c = rgba(getComputedStyle(at).backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; } return stack.reduceRight((under, c) => over(c, under), [255, 255, 255, 1]); };
    const light = (c: number[]): number => { const [r, g, b] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), seen = new Set<Element>();
    for (let n = words.nextNode(); n; n = words.nextNode()) {
      const e = n.parentElement!; if (!n.nodeValue?.trim() || seen.has(e) || !shown(e) || e.closest("svg, :disabled, [aria-hidden=true]")) continue; seen.add(e);
      const s = getComputedStyle(e), back = behind(e), front = over(rgba(s.color), back), [a, b] = [light(front), light(back)].sort((x, y) => y - x), size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700), ratio = (a! + 0.05) / (b! + 0.05);
      if (ratio < (large ? 3 : 4.5) - 0.01) found.push({ rule: "contrast", what: `${ratio.toFixed(2)} ${say(e)}` });
    }
    for (const e of root.querySelectorAll("button, select, input:not([type=checkbox]):not([type=radio]):not([type=file]), summary")) if (shown(e) && e.getBoundingClientRect().height < 23.5) found.push({ rule: "too small", what: `${Math.round(e.getBoundingClientRect().height)} px ${say(e)}` });
    // A view scrolls by itself, so it can be too wide while the page is not.
    for (const box of [document.documentElement, root]) if (box.scrollWidth > box.clientWidth + 1) { found.push({ rule: "too wide", what: `${box.scrollWidth} in ${box.clientWidth}` }); break; }
    return found as never;
  }, within);
}
/** Goes through with the Tab key, and names what took the focus without showing it. */
export async function unseenFocus(page: Page, within: string, steps = 40): Promise<readonly Fault[]> {
  const found: Fault[] = [];
  await page.evaluate((w) => { const r = document.querySelector<HTMLElement>(w)!; r.tabIndex = -1; r.focus(); }, within);
  for (let n = 0; n < steps; n++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate((w) => {
      const e = document.activeElement as HTMLElement | null; if (!e || !document.querySelector(w)!.contains(e)) return null;
      const show = (x: Element): boolean => { const s = getComputedStyle(x); return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 1) || s.boxShadow !== "none"; };
      return { seen: show(e) || (e.parentElement !== null && show(e.parentElement)), what: `<${e.tagName.toLowerCase()}> ${(e.textContent ?? "").trim().slice(0, 40)}` };
    }, within);
    if (at === null) break;
    if (!at.seen) found.push({ rule: "focus", what: at.what });
  }
  return found;
}
