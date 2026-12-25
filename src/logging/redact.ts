/** Keeps tokens, passwords, codes and e-mail addresses out of the logs. */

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

const FIELD_NAMES =
  "(?:access_|refresh_|id_)?token|client_secret|(?:connector_)?password|device_code|code_verifier";

/** What to hide in running text, and what to leave standing before it. */
const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer\s+)[^\s"',]+/gi, `$1${HIDDEN}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, HIDDEN],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, HIDDEN],
  // name=value in a form, "name": "value" in JSON
  [new RegExp(`\\b((?:${FIELD_NAMES})(?:=|"\\s*:\\s*"))[^\\s"&]+`, "gi"), `$1${HIDDEN}`],
  // Only in an address: elsewhere a code says what went wrong
  [/([?&]code=)[^\s"&]+/gi, `$1${HIDDEN}`],
];

export function redactText(text: string): string {
  return PATTERNS.reduce((result, [pattern, put]) => result.replace(pattern, put), text);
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
