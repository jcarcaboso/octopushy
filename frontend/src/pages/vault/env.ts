import { detect, pairs } from "../variables/format";

/** The NAME=value pairs of a revealed value that reads as an env file, else null. Nothing is known before a reveal. */
export function envPairs(value: string | null | undefined): { name: string; value: string }[] | null {
  if (typeof value !== "string" || !value.includes("\n") || detect(value) !== "env") return null;
  const found = pairs(value);
  return found.length > 0 ? found : null;
}
