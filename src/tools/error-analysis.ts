import { textOrUndefined } from "./tool-helpers.js";
import { extractHttpInfo, sanitizePayload, sanitizeText } from "./sanitize.js";

export interface ErrorType {
  category: string;
  httpCode: number | null;
  hint: string;
}

const HINTS: Record<string, string> = {
  HTTP_AUTH: "O servico de destino recusou a credencial ou a permissao; confira a conta do componente.",
  HTTP_NOT_FOUND: "Recurso nao encontrado no destino; confira URL, path e parametros do componente.",
  HTTP_RATE_LIMIT: "O destino limitou as chamadas (429); reduza a frequencia ou o paralelismo.",
  HTTP_CLIENT: "O destino rejeitou a requisicao (4xx); confira payload, path, query e headers.",
  HTTP_SERVER: "Falha no servico de destino (5xx); verifique a saude do destino antes de reprocessar.",
  TIMEOUT: "Tempo esgotado esperando o destino; veja durationMs dos steps e a saude do destino.",
  CONNECTION: "Nao conectou ao destino (DNS, rede, porta ou certificado); confira host e conectividade.",
  ENGINE: "A engine do tenant nao respondeu; o problema e da plataforma, nao do diagrama.",
  JAVASCRIPT: "Erro no script do componente JavaScript; confira o codigo e o formato da entrada.",
  JOLT: "Erro na transformacao Jolt; confira a spec e se a entrada tem os campos esperados.",
  PAYLOAD_FORMAT: "Entrada fora do formato esperado (JSON/XML invalido ou campo faltando); veja o input do step.",
  MEMORY: "Falta de memoria na execucao; o payload pode ser grande demais.",
  UNKNOWN: "Tipo nao reconhecido; leia errorSummary e o input do step que falhou.",
};

const TEXT_RULES: Array<[RegExp, string]> = [
  [/Failed to connect to engine/i, "ENGINE"],
  [/OutOfMemory/i, "MEMORY"],
  [/timed?[ -]?out|SocketTimeout|TimeoutException/i, "TIMEOUT"],
  [/Connection refused|ConnectException|UnknownHost|No route to host|SSLHandshake|PKIX|certificate|Connection reset/i, "CONNECTION"],
  [/ScriptException|ReferenceError|TypeError|SyntaxError|javascript|graal/i, "JAVASCRIPT"],
  [/jolt|SpecException/i, "JOLT"],
  [/JsonParse|JsonMapping|MismatchedInput|Unexpected character|Unrecognized token|SAXParse|Malformed|NumberFormat/i, "PAYLOAD_FORMAT"],
];

const HTTP_CODE = /(?:statusCode|status code|status|HTTP)\s*[:=]?\s*\(?([1-5]\d{2})\b/i;

function categoryFromCode(code: number): string | undefined {
  if (code === 401 || code === 403) return "HTTP_AUTH";
  if (code === 404) return "HTTP_NOT_FOUND";
  if (code === 408 || code === 504) return "TIMEOUT";
  if (code === 429) return "HTTP_RATE_LIMIT";
  if (code >= 400 && code < 500) return "HTTP_CLIENT";
  if (code >= 500) return "HTTP_SERVER";
  return undefined;
}

export function classifyError(text: unknown, httpCode?: unknown): ErrorType {
  const message = typeof text === "string" ? text : "";
  let code = Number(httpCode);
  if (!Number.isInteger(code) || code < 100) {
    const match = HTTP_CODE.exec(message);
    code = match ? Number(match[1]) : NaN;
  }
  const valid = Number.isInteger(code) && code >= 100;
  let category = valid ? categoryFromCode(code) : undefined;
  if (!category || category === "HTTP_SERVER") {
    const byText = TEXT_RULES.find(([re]) => re.test(message))?.[1];
    if (byText) category = byText;
  }
  category ??= "UNKNOWN";
  return { category, httpCode: valid ? code : null, hint: HINTS[category]! };
}

export function firstLine(text: unknown, max = 200): string | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  return sanitizeText(text.trim().split("\n")[0]!.trim(), max);
}

function durationMs(step: any): number | null {
  const start = Date.parse(String(step?.startDate ?? ""));
  const end = Date.parse(String(step?.endDate ?? ""));
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

export interface StepsSummary {
  steps: Array<Record<string, unknown>>;
  errorCount: number;
  incompleteCount: number;
  totalDurationMs: number | null;
  slowestStep: { activityLabel: unknown; durationMs: number } | null;
}

/** Normaliza os steps: tempo, http (allowlist), erro classificado e, no step com erro, a entrada. */
export function summarizeSteps(items: any[]): StepsSummary {
  let incompleteCount = 0;
  let errorCount = 0;
  let total = 0;
  let anyDuration = false;
  let slowestStep: StepsSummary["slowestStep"] = null;
  const steps = items.map((step, index) => {
    const status = textOrUndefined(step, "status") ?? null;
    const isError = String(status).toUpperCase() === "ERROR";
    const duration = durationMs(step);
    if (duration !== null) {
      anyDuration = true;
      total += duration;
      if (!slowestStep || duration > slowestStep.durationMs) {
        slowestStep = { activityLabel: textOrUndefined(step, "activityLabel") ?? null, durationMs: duration };
      }
    }
    const base: Record<string, unknown> = {
      activityLabel: textOrUndefined(step, "activityLabel") ?? null,
      status,
      resourceType: textOrUndefined(step, "resourceType") ?? null,
      startDate: textOrUndefined(step, "startDate") ?? null,
      endDate: textOrUndefined(step, "endDate") ?? null,
      durationMs: duration,
    };
    const http = extractHttpInfo(step?.inHeaders, step?.outHeaders);
    if (http) base.http = http;
    if (isError) {
      errorCount++;
      const out = textOrUndefined(step, "outMessage");
      base.error = typeof out === "string" && out.trim() !== "" ? sanitizeText(out.trim(), 600) : null;
      base.errorType = classifyError(out, http?.CamelHttpResponseCode);
      base.input = sanitizePayload(textOrUndefined(step, "inMessage"), 800);
      if (index > 0) base.previousOutput = sanitizePayload(textOrUndefined(items[index - 1], "outMessage"), 800);
    }
    const component = step?.componentDTO;
    if (component === null || component === undefined) {
      incompleteCount++;
      base.incomplete = true;
      base.note = "Step sem componentDTO; detalhes do componente indisponiveis.";
    } else {
      base.incomplete = false;
      base.component = {
        id: textOrUndefined(component, "id") ?? null,
        name: textOrUndefined(component, "name") ?? null,
      };
    }
    return base;
  });
  return { steps, errorCount, incompleteCount, totalDurationMs: anyDuration ? total : null, slowestStep };
}

const COMPARED_HTTP_FIELDS = ["CamelHttpResponseCode", "CamelHttpMethod", "CamelHttpUri", "CamelHttpPath", "CamelHttpQuery"];

/** Diferencas entre a execucao com erro e a ultima execucao DONE do mesmo fluxo. */
export function compareWithSuccess(
  failed: Array<Record<string, unknown>>,
  success: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const differences: Array<Record<string, unknown>> = [];
  const failedLabels = new Set(failed.map((s) => s.activityLabel));
  const notReached = success.map((s) => s.activityLabel).filter((l) => !failedLabels.has(l));
  if (notReached.length > 0) differences.push({ kind: "NOT_REACHED", steps: notReached });
  const successByLabel = new Map(success.map((s) => [s.activityLabel, s]));
  for (const step of failed) {
    const ok = successByLabel.get(step.activityLabel);
    if (!ok) {
      differences.push({ kind: "ONLY_IN_ERROR", step: step.activityLabel });
      continue;
    }
    if (step.status !== ok.status) {
      differences.push({ kind: "STATUS_DIFF", step: step.activityLabel, error: step.status, success: ok.status });
    }
    const httpErr = (step.http ?? {}) as Record<string, string>;
    const httpOk = (ok.http ?? {}) as Record<string, string>;
    for (const field of COMPARED_HTTP_FIELDS) {
      if (httpErr[field] !== httpOk[field]) {
        differences.push({
          kind: "HTTP_DIFF",
          step: step.activityLabel,
          field,
          error: httpErr[field] ?? null,
          success: httpOk[field] ?? null,
        });
      }
    }
    const dErr = step.durationMs;
    const dOk = ok.durationMs;
    if (typeof dErr === "number" && typeof dOk === "number" && dErr > 1000 && dErr > dOk * 3) {
      differences.push({ kind: "SLOWER", step: step.activityLabel, errorMs: dErr, successMs: dOk });
    }
  }
  return differences;
}

/** O path de steps usa o offset com dois pontos (+00:00); a listagem devolve +0000. */
export function normalizeCreatedDate(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
}
