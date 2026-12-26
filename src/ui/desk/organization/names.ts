/** Names and ids made from whatever a person typed or a file was called. The person's own words are kept for showing. */
const made = (text: string, bad: RegExp, start: RegExp, max: number, fallback: string): string => text.replace(bad, "-").replace(start, "").slice(0, max).replace(/[-_]+$/, "") || fallback;

/** A document's short name: letters, digits, "-" and "_", starting with a letter or digit. */
export const documentId = (file: string): string => made(file.replace(/\.[^.]+$/, ""), /[^A-Za-z0-9_-]+/g, /^[^A-Za-z0-9]+/, 40, "document");
/** A lower-case name with single hyphens that starts with a letter: an organization's, or a records system's. */
export const slugOf = (text: string, fallback: string): string => made(text.toLowerCase(), /[^a-z0-9]+/g, /^[^a-z]+/, 48, fallback);
/** A step's id. Nothing usable gives "". */
export const stepId = (name: string): string => made(name.toLowerCase(), /[^a-z0-9]+/g, /^-+/, 40, "");
/** What a new step produces, short enough and starting with a letter, as the model asks. */
export function resultName(name: string): string {
  const words = name.replace(/[^A-Za-z0-9]+/g, " ").trim(), led = /^[A-Za-z]/.test(words) ? words : `Step ${words}`;
  return `${led.slice(0, 53).trim()} result`;
}
