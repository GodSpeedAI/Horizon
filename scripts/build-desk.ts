/**
 * Builds the desk bundle: `src/ui/desk/client/main.tsx` -> `dist/desk/app.js`, and the Astryx stylesheets plus the desk's own
 * -> `dist/desk/app.css`. The Cognate React and Astryx packages ship source, so they are bundled here, not reused prebuilt.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cobaltCss, compositionCss, explorerCss, stylesheetPaths, trajectoryCss } from "@godspeedai/cognate-ui-astryx/styles";

const root = join(import.meta.dir, "..");

/** The Workbench's three typefaces, carried in the stylesheet: the desk needs no other request, or host, to look right. */
const fontCss = () => (([["Inter", "inter", "100 900"], ["Space Grotesk", "space-grotesk", "300 700"], ["JetBrains Mono", "jetbrains-mono", "100 800"]]) as const)
  .map(([family, id, weight]) => `@font-face{font-family:"${family}";font-style:normal;font-display:swap;font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(join(root, "node_modules/@fontsource-variable", id, "files", `${id}-latin-wght-normal.woff2`)).toString("base64")}) format("woff2")}`)
  .join("\n") + "\n";

export async function buildDesk(outdir: string = join(root, "dist", "desk")): Promise<{ readonly js: string; readonly css: string }> {
  mkdirSync(outdir, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(root, "src/ui/desk/client/main.tsx")],
    outdir,
    naming: "app.js",
    target: "browser",
    format: "esm",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!result.success) throw new Error(`desk bundle failed: ${result.logs.map((l) => l.message).join("; ")}`);
  const css = fontCss() + cobaltCss + compositionCss + explorerCss + [...stylesheetPaths(), join(root, "src/ui/desk/desk.css"), join(root, "src/ui/desk/blocks/blocks.css"), join(root, "src/ui/desk/organization/organization.css")].map((path) => readFileSync(path, "utf8")).join("\n") + "\n" + trajectoryCss;
  writeFileSync(join(outdir, "app.css"), css);
  return { js: join(outdir, "app.js"), css: join(outdir, "app.css") };
}

if (import.meta.main) {
  const built = await buildDesk();
  console.log(`built ${built.js} and ${built.css}`);
}
