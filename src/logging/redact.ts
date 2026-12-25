/** Hides tokens, passwords, codes and e-mail addresses in the forms they usually have. */

import { inspect } from "node:util";

const HIDDEN = "[REDACTED]";
const MAX_DEPTH = 6;

/** Field names as they are compared: lower case, without "_" and "-". */
const SENSITIVE_FIELDS = new Set([
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "secret",
  "clientsecret",
  "password",
  "connectorpassword",
  "authorization",
  "cookie",
  "devicecode",
  "codeverifier",
  "email",
]);

const FIELD_NAMES = "token|secret|password|device_?code|code_?verifier";
const VALUE = String.raw`"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s"'&,;)}\]]+`;

/** What to hide in running text, and what to leave standing before it. */
const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // The whole line: what follows the name differs from scheme to scheme
  [/\b(authorization|cookie)(["']?\s*[:=]\s*)[^\r\n]+/gi, `$1$2${HIDDEN}`],
  [/\b(Bearer\s+)[^\s"',]+/gi, `$1${HIDDEN}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, HIDDEN],
  // With a limit, or every long word would be searched from each of its letters
  [/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g, HIDDEN],
  // name=value, name: value and "name": "value", also at the end of a longer name
  [
    new RegExp(String.raw`(${FIELD_NAMES})(\\*["']?\s*[:=]\s*\\*)(?:${VALUE})`, "gi"),
    `$1$2${HIDDEN}`,
  ],
  // Only in an address or a form: elsewhere a code says what went wrong
  [/([?&]code=)[^\s"&]+|\b(code=)[^\s"&]+(?=&)/gi, `$1$2${HIDDEN}`],
];

/**
 * Hides the known forms above. It cannot know a secret that stands in a text
 * without a name, so no text that may hold one belongs in a log to begin with.
 */
export function redactText(text: string): string {
  return PATTERNS.reduce((result, [pattern, put]) => result.replace(pattern, put), text);
}

/** An error with its stack and causes, for the moments when no logger is there. */
export function redactError(error: unknown): string {
  return redactText(inspect(error));
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactText(value);
  if (value instanceof Error) return redactText(value.message);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[...]";
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  return redactFields(value as Record<string, unknown>, depth + 1);
}

export function redactFields(fields: Record<string, unknown>, depth = 0): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      SENSITIVE_FIELDS.has(name.toLowerCase().replace(/[_-]/g, ""))
        ? HIDDEN
        : redactValue(value, depth),
    ])
  );
}
