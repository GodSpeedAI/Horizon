/**
 * The shared surface contract (`cognate.surface/2`), re-exported from the installed
 * `@godspeedai/cognate-ui-astryx` package by relative path.
 *
 * Why not the package root: its `src/index.tsx` entry also carries the shell/chat
 * components, which typecheck only under a react JSX import source. This repo's global
 * JSX source is `@opentui/react` (desk files opt into react per-file), so importing the
 * root entry here fails typecheck inside the package. The contract modules themselves
 * (`semantic-surface`, `surface-renderers`, `reference`) are clean under both. The
 * package `exports` map exposes only `.` and `./styles`, hence the relative path into
 * the flat `node_modules` layout `bun install` produces.
 */
export { readSurface, referenceKey, resolveReference, SURFACE_LIMITS } from "../../../node_modules/@godspeedai/cognate-ui-astryx/src/semantic-surface.ts";
export { SurfaceView } from "../../../node_modules/@godspeedai/cognate-ui-astryx/src/surface-renderers.tsx";
export type {
  ReferenceReader,
  ReferenceReadResult,
  SurfaceBlock,
  SurfaceEnvelope,
  SurfaceProjection,
  SurfaceReadOutcome,
  SurfaceTone,
} from "../../../node_modules/@godspeedai/cognate-ui-astryx/src/semantic-surface.ts";
