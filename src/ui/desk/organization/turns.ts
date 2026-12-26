/** Which organization the person is looking at. An answer asked for on an earlier one is told apart and left alone. */
export function turns(): { readonly leave: () => void; readonly here: () => () => boolean } {
  let now = 0;
  return { leave: () => void now++, here: () => { const asked = now; return () => asked === now; } };
}
