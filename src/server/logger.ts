const KEY_PATTERN = /AIza[0-9A-Za-z_-]{20,}/g;
const SECRET_HEADERS = /key|authorization|cookie|token|secret/i;

/** Redact API-key-looking strings and secret-looking fields from anything that is about to be logged. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.replace(KEY_PATTERN, "[redacted]");
  if (value instanceof Error) return redact(value.message, depth + 1);
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_HEADERS.test(k) ? "[redacted]" : redact(v, depth + 1);
  return out;
}

type Level = "debug" | "info" | "warn" | "error";

export type LogSink = (line: string) => void;
let sink: LogSink = (line) => process.stderr.write(line + "\n");
export function setLogSink(s: LogSink): void {
  sink = s;
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (level === "debug" && !process.env.DEBUG_LOG) return;
  sink(JSON.stringify({ level, msg: redact(msg), ...(redact(fields) as object), t: new Date().toISOString() }));
}
