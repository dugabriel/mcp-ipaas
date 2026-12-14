const CAMEL_KEYS = [
  "CamelHttpMethod",
  "CamelHttpUri",
  "CamelHttpUrl",
  "CamelHttpPath",
  "CamelHttpQuery",
  "CamelHttpRawQuery",
  "CamelHttpResponseCode",
  "CamelHttpResponseText",
  "Content-Type",
] as const;

const SENSITIVE_KEY = /account|auth|token|secret|pass(word|wd)?|credential|api[-_]?key|private|cookie|bearer|signature|cert|connectionPath|finalConnections|positions/i;
const SAFE_ACCOUNT_KEY = /^account.*type$|^auth.*type$/i;
const SENSITIVE_PARAM = /token|secret|pass|key|auth|sig|credential|session|code/i;
const MASKED_KEY = /^(key|apikey|api[-_]key|x[-_]api[-_]key|access[-_]?key|client[-_]?id)$|token|secret|pass(word|wd)?|senha|signature|credential|session/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const AUTH_VALUE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_ASSIGN =
  /(["']?[\w-]*(?:token|secret|password|passwd|senha|api[-_]?key|apikey|client[-_]?secret)[\w-]*["']?\s*[:=]\s*)(["'])[^"'\r\n]*\2/gi;
const SECRET_PATH_SEGMENT = /(\/(?:api[-_]?key|apikey|token|access[-_]?token|secret|key)\/)[^/?#\s"']+/gi;
const SECRET_VALUE = [
  /AIza[0-9A-Za-z_-]{35}/g,
  /\beyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*){0,2}/g,
  /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

const MAX_STRING = 300;
const MAX_DEPTH = 4;
const MAX_ITEMS = 30;

export function maskQuery(query: string): string {
  return query
    .split("&")
    .map((pair) => {
      const idx = pair.indexOf("=");
      if (idx < 0) return pair;
      const name = pair.slice(0, idx);
      return SENSITIVE_PARAM.test(name) ? `${name}=***` : pair;
    })
    .join("&");
}

export function maskUrl(value: string): string {
  return value
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1")
    .replace(/\?([^\s#]*)/, (_m, q: string) => "?" + maskQuery(q));
}

export interface SanitizeLimits {
  depth: number;
  string: number;
}

const CONFIG_LIMITS: SanitizeLimits = { depth: MAX_DEPTH, string: MAX_STRING };

export function sanitizeText(value: string, max = MAX_STRING): string {
  return cleanString(value, max);
}

/** Payload (JSON ou texto) limpo e cortado em `max` caracteres. */
export function sanitizePayload(raw: unknown, max: number): string | null {
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
  if (text === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return cleanString(text, max);
  }
  if (!parsed || typeof parsed !== "object") return cleanString(text, max);
  const out = JSON.stringify(sanitizeConfig(parsed, 0, { depth: 6, string: 200 }));
  return out.length <= max ? out : out.slice(0, max) + "...[truncado]";
}

function cleanString(value: string, max = MAX_STRING): string {
  let out = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? maskUrl(value) : value;
  out = out
    .replace(AUTH_VALUE, "$1 ***")
    .replace(EMAIL, "***@***")
    .replace(SECRET_ASSIGN, "$1$2***$2")
    .replace(SECRET_PATH_SEGMENT, "$1***");
  for (const re of SECRET_VALUE) out = out.replace(re, "***");
  return out.length <= max ? out : out.slice(0, max) + "...[truncado]";
}

function parseHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) out[k] = String(v);
    return out;
  }
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parseHeaders(parsed);
  } catch {
    // formato texto "{k=v, k2=v2}"
  }
  const out: Record<string, string> = {};
  for (const key of CAMEL_KEYS) {
    const re = new RegExp(`(?:^|[{\\s,])${key}=(.*?)(?=,\\s*[A-Za-z][\\w.-]*=|\\}\\s*$|$)`, "s");
    const match = re.exec(raw);
    if (match) out[key] = match[1]!.trim();
  }
  return out;
}

/** Extrai so os headers Camel HTTP e Content-Type (allowlist); query e URI saem mascaradas. */
export function extractHttpInfo(...rawHeaders: unknown[]): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const raw of rawHeaders) {
    const headers = parseHeaders(raw);
    if (!headers) continue;
    for (const key of CAMEL_KEYS) {
      const found = Object.keys(headers).find((k) => k.toLowerCase() === key.toLowerCase());
      if (!found || result[key] !== undefined) continue;
      const value = headers[found]!;
      result[key] = key === "CamelHttpQuery" || key === "CamelHttpRawQuery" ? cleanString(maskQuery(value)) : cleanString(value);
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function isMaskedValue(key: string, value: unknown): boolean {
  if (typeof value !== "string" || value === "") return false;
  if (/^code$/i.test(key)) return value.length >= 20;
  return MASKED_KEY.test(key);
}

/** Copia a configuracao do componente sem chaves de conta/credencial e sem valores sensiveis. */
export function sanitizeConfig(value: unknown, depth = 0, limits: SanitizeLimits = CONFIG_LIMITS): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return cleanString(value, limits.string);
  if (typeof value !== "object") return value;
  if (depth >= limits.depth) return "[omitido: profundo]";
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => sanitizeConfig(v, depth + 1, limits));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (key === "subFlow") continue;
    if (SENSITIVE_KEY.test(key) && !SAFE_ACCOUNT_KEY.test(key)) continue;
    out[key] = isMaskedValue(key, v) ? "***" : sanitizeConfig(v, depth + 1, limits);
  }
  return out;
}
