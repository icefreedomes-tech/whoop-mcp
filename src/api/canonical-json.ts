/**
 * JSON of a value that does not depend on the order in which its keys were written,
 * at any depth. Two records are the same when these texts are, and only then.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "object" && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([left], [right]) => (left < right ? -1 : 1)))
      : part
  );
}
