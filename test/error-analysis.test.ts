import { describe, it, expect } from "vitest";
import { registerIpaasTools } from "../src/tools/ipaas-tools.js";
import { classifyError, compareWithSuccess, normalizeCreatedDate, summarizeSteps } from "../src/tools/error-analysis.js";
import { SessionStore } from "../src/session/session-store.js";
import { loadConfig } from "../src/config/config.js";

class FakeMcpServer {
  handlers = new Map<string, (args: any) => Promise<any>>();
  registerTool(name: string, _meta: unknown, handler: (args: any) => Promise<any>) {
    this.handlers.set(name, handler);
  }
}

function setup(apiClient: any) {
  const sessionStore = new SessionStore();
  sessionStore.set({ token: "token-secret", cookies: [], capturedAt: Date.now(), ttlMs: 48 * 3600_000 });
  const server = new FakeMcpServer();
  registerIpaasTools(server as any, { config: loadConfig({}), sessionStore, apiClient, authService: {} as any });
  return async (name: string, args: any = {}) => (await server.handlers.get(name)!(args)).content[0]!.text as string;
}

const ok = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });

describe("classifyError", () => {
  it.each([
    ["HTTP operation failed invoking https://x with statusCode: 401", undefined, "HTTP_AUTH", 401],
    ["boom", "404", "HTTP_NOT_FOUND", 404],
    ["HTTP operation failed invoking https://x with statusCode: 500", undefined, "HTTP_SERVER", 500],
    ["java.net.SocketTimeoutException: Read timed out", undefined, "TIMEOUT", null],
    ["java.net.ConnectException: Connection refused", undefined, "CONNECTION", null],
    ["Failed to connect to engine-abc", "500", "ENGINE", 500],
    ["org.graalvm.polyglot.PolyglotException: TypeError: x is undefined", undefined, "JAVASCRIPT", null],
    ["com.bazaarvoice.jolt.exception.SpecException", undefined, "JOLT", null],
    ["algo estranho", undefined, "UNKNOWN", null],
  ])("%s -> %s", (text, code, category, httpCode) => {
    const type = classifyError(text, code);
    expect(type.category).toBe(category);
    expect(type.httpCode).toBe(httpCode);
    expect(type.hint.length).toBeGreaterThan(10);
  });
});

describe("sanitize de URL", () => {
  it("mascara a api-key no path da URL de webhook", () => {
    const steps = summarizeSteps([
      { status: "ERROR", activityLabel: "x", inHeaders: { CamelHttpUri: "https://api-ipaas.totvs.app/ipaas/api/v1/integrations/abc/api-key/SEGREDO-1" } },
    ]);
    expect((steps.steps[0]!.http as any).CamelHttpUri).toBe("https://api-ipaas.totvs.app/ipaas/api/v1/integrations/abc/api-key/***");
  });
});

describe("summarizeSteps", () => {
  it("traz duracao, step mais lento e, no erro, input e previousOutput limpos", () => {
    const summary = summarizeSteps([
      { status: "DONE", activityLabel: "A", startDate: "2026-01-01T00:00:00.000+00:00", endDate: "2026-01-01T00:00:00.100+00:00", outMessage: '{"id":1,"token":"tok-1"}', componentDTO: { id: "c1", name: "A" } },
      {
        status: "ERROR",
        activityLabel: "B",
        startDate: "2026-01-01T00:00:00.100+00:00",
        endDate: "2026-01-01T00:00:02.100+00:00",
        inMessage: '{"email":"pessoa@x.com","password":"p1"}',
        outMessage: "HTTP operation failed with statusCode: 404",
        componentDTO: { id: "c2", name: "B" },
      },
    ]);
    expect(summary.totalDurationMs).toBe(2100);
    expect(summary.slowestStep).toEqual({ activityLabel: "B", durationMs: 2000 });
    const err = summary.steps[1]!;
    expect((err.errorType as any).category).toBe("HTTP_NOT_FOUND");
    expect(err.input).not.toContain("pessoa@x.com");
    expect(err.input).not.toContain("p1");
    expect(err.previousOutput).toContain('"id":1');
    expect(err.previousOutput).not.toContain("tok-1");
  });
});

describe("compareWithSuccess", () => {
  it("aponta steps nao alcancados, codigo HTTP diferente e lentidao", () => {
    const failed = [
      { activityLabel: "A", status: "DONE", durationMs: 100 },
      { activityLabel: "B", status: "ERROR", durationMs: 9000, http: { CamelHttpResponseCode: "500", CamelHttpPath: "/x" } },
    ];
    const success = [
      { activityLabel: "A", status: "DONE", durationMs: 100 },
      { activityLabel: "B", status: "DONE", durationMs: 300, http: { CamelHttpResponseCode: "200", CamelHttpPath: "/x" } },
      { activityLabel: "C", status: "DONE", durationMs: 50 },
    ];
    const kinds = compareWithSuccess(failed, success).map((d) => `${d.kind}:${d.field ?? ""}`);
    expect(kinds).toEqual(["NOT_REACHED:", "STATUS_DIFF:", "HTTP_DIFF:CamelHttpResponseCode", "SLOWER:"]);
  });
});

describe("normalizeCreatedDate", () => {
  it("converte +0000 em +00:00", () => {
    expect(normalizeCreatedDate("2026-12-14T12:42:06.346+0000")).toBe("2026-12-14T12:42:06.346+00:00");
    expect(normalizeCreatedDate("2026-12-14T12:42:06.346+00:00")).toBe("2026-12-14T12:42:06.346+00:00");
  });
});

describe("investigar_erro", () => {
  const detail = {
    id: "m1",
    status: "ERROR",
    integrationId: "int-1",
    diagramId: "diag-1",
    createdDate: "2026-12-14T12:00:00.000+0000",
    message: "HTTP operation failed invoking https://hube.totvs.app/api with statusCode: 500\n\tat x",
    finalComponent: "Busca clientes",
  };
  const failedSteps = {
    items: [
      { status: "DONE", activityLabel: "Timer", componentDTO: { id: "t", name: "Timer" }, startDate: "2026-12-14T12:00:00.000+00:00", endDate: "2026-12-14T12:00:00.010+00:00" },
      {
        status: "ERROR",
        activityLabel: "Busca clientes",
        componentDTO: { id: "comp-rest", name: "Hub" },
        inHeaders: "{Authorization=Bearer abc, CamelHttpMethod=GET, CamelHttpUri=https://hube.totvs.app/, CamelHttpPath=/api/customers, CamelHttpResponseCode=500}",
        inMessage: '{"page":1}',
        outMessage: "HTTP operation failed with statusCode: 500",
        startDate: "2026-12-14T12:00:00.010+00:00",
        endDate: "2026-12-14T12:00:05.010+00:00",
      },
    ],
  };
  const successSteps = {
    items: [
      { status: "DONE", activityLabel: "Timer", componentDTO: { id: "t", name: "Timer" }, startDate: "2026-12-14T11:00:00.000+00:00", endDate: "2026-12-14T11:00:00.010+00:00" },
      {
        status: "DONE",
        activityLabel: "Busca clientes",
        componentDTO: { id: "comp-rest", name: "Hub" },
        inHeaders: "{CamelHttpMethod=GET, CamelHttpUri=https://hube.totvs.app/, CamelHttpPath=/api/customers, CamelHttpResponseCode=200}",
        startDate: "2026-12-14T11:00:00.010+00:00",
        endDate: "2026-12-14T11:00:00.310+00:00",
      },
    ],
  };
  const flow = {
    items: [
      {
        id: "int-1",
        name: "Clientes",
        flow: {
          start: "t1",
          activities: {
            t1: { id: "t1", type: "QUARTZ", label: "Timer", connections: { next: ["r1"], previous: [] } },
            r1: {
              id: "r1",
              type: "REST",
              label: "Busca clientes",
              componentId: "comp-rest",
              connections: { next: [], previous: ["t1"] },
              configurations: { accountId: "ACC-1", accountType: "TOKEN", inQuery: { PageSize: "100" } },
            },
          },
        },
      },
    ],
  };

  function api() {
    const paths: string[] = [];
    return {
      paths,
      get: async (path: string) => {
        paths.push(path);
        if (path.includes("/v4/messages/m1")) return ok(detail);
        if (path.includes("/v3/steps/int-1/2026-12-14T12%3A00%3A00.000%2B00%3A00/m1")) return ok(failedSteps);
        if (path.includes("/v3/steps/int-1/") && path.endsWith("/ok-1")) return ok(successSteps);
        return { status: 404, body: "" };
      },
      getDiagramFlow: async () => ok(flow),
      getMessages: async () => ok({ items: [{ id: "ok-1", createdDate: "2026-12-14T11:00:00.000+0000" }] }),
    };
  }

  it("junta detalhe, steps, no configurado e comparacao com o ultimo DONE", async () => {
    const client = api();
    const out = await setup(client)("investigar_erro", { messageId: "m1" });
    const parsed = JSON.parse(out);
    expect(parsed.errorType.category).toBe("HTTP_SERVER");
    expect(parsed.failedStep.activityLabel).toBe("Busca clientes");
    expect(parsed.failedStep.http.CamelHttpPath).toBe("/api/customers");
    expect(parsed.failedStep.input).toBe('{"page":1}');
    expect(parsed.configuredNode.config).toEqual({ accountType: "TOKEN", inQuery: { PageSize: "100" } });
    expect(parsed.path.map((p: any) => p.httpCode)).toEqual([null, "500"]);
    expect(parsed.lastSuccess.messageId).toBe("ok-1");
    expect(parsed.lastSuccess.differences.some((d: any) => d.field === "CamelHttpResponseCode")).toBe(true);
    expect(parsed.lastSuccess.differences.some((d: any) => d.kind === "SLOWER")).toBe(true);
    expect(out).not.toContain("ACC-1");
    expect(out).not.toContain("Authorization");
  });

  it("failedStep e o primeiro erro; erros do Global Error vao para otherErrorSteps", async () => {
    const client = api();
    const withHandler = {
      items: [
        ...failedSteps.items,
        { status: "ERROR", activityLabel: "Notifica erro", componentDTO: { id: "n", name: "N" }, outMessage: "statusCode: 403" },
      ],
    };
    const get = client.get;
    client.get = async (path: string) =>
      path.includes("/v3/steps/int-1/2026-12-14T12%3A00%3A00.000%2B00%3A00/m1") ? ok(withHandler) : get(path);
    const parsed = JSON.parse(await setup(client)("investigar_erro", { messageId: "m1", compararComSucesso: false }));
    expect(parsed.failedStep.activityLabel).toBe("Busca clientes");
    expect(parsed.otherErrorSteps[0].activityLabel).toBe("Notifica erro");
    expect(parsed.otherErrorSteps[0].errorType.category).toBe("HTTP_AUTH");
  });

  it("sem messageId orienta para listar_mensagens", async () => {
    const out = await setup(api())("investigar_erro", { messageId: " " });
    expect(out).toContain("INVALID_ID");
  });

  it("compararComSucesso=false nao busca o ultimo DONE", async () => {
    const out = await setup(api())("investigar_erro", { messageId: "m1", compararComSucesso: false });
    expect(JSON.parse(out).lastSuccess).toBeUndefined();
  });
});

describe("resumir_erros com amostras", () => {
  it("abre mensagens dos maiores grupos e traz variantes por tipo de erro", async () => {
    const items = [
      { id: "1", finalComponent: "REST A" },
      { id: "2", finalComponent: "REST A" },
      { id: "3", finalComponent: "JS B" },
    ];
    const details: Record<string, string> = {
      "1": "HTTP operation failed with statusCode: 401",
      "2": "HTTP operation failed with statusCode: 401",
      "3": "TypeError: x is undefined",
    };
    const client = {
      scanMessages: async () => ({ items, pagesFetched: 1, scanComplete: true, total: 3, lastResponse: ok({}) }),
      get: async (path: string) => ok({ status: "ERROR", message: details[path.split("/").pop()!] }),
    };
    const out = await setup(client)("resumir_erros", { amostras: 2 });
    const parsed = JSON.parse(out);
    expect(parsed.errors[0].samples).toHaveLength(2);
    expect(parsed.errors[0].variants[0].count).toBe(2);
    expect(parsed.byErrorTypeInSamples).toEqual({ HTTP_AUTH: 2, JAVASCRIPT: 1 });
  });

  it("amostras=0 nao abre mensagens", async () => {
    const client = {
      scanMessages: async () => ({ items: [{ id: "1", finalComponent: "X" }], pagesFetched: 1, scanComplete: true, total: 1, lastResponse: ok({}) }),
      get: async () => {
        throw new Error("nao deveria chamar");
      },
    };
    const parsed = JSON.parse(await setup(client)("resumir_erros", { amostras: 0 }));
    expect(parsed.errors[0].samples).toBeUndefined();
  });
});

describe("sanitizacao em detalhar_mensagem e analisar_mensagem_erro", () => {
  it("detalhar_mensagem mascara token e e-mail no payload DONE e classifica o erro", async () => {
    const done = { get: async () => ok({ id: "m", status: "DONE", message: '{"token":"tok-9","email":"a@b.com","ok":true}' }) };
    const out = await setup(done)("detalhar_mensagem", { messageId: "m" });
    expect(out).not.toContain("tok-9");
    expect(out).not.toContain("a@b.com");
    expect(out).toContain("ok");
    const err = { get: async () => ok({ id: "m", status: "ERROR", message: "Read timed out\nat x" }) };
    expect(JSON.parse(await setup(err)("detalhar_mensagem", { messageId: "m" })).errorType.category).toBe("TIMEOUT");
  });

  it("analisar_mensagem_erro mascara segredos no JSON e no texto", async () => {
    const call = setup({});
    const json = await call("analisar_mensagem_erro", {
      payloadLog: JSON.stringify({ status: "ERROR", message: "statusCode: 403", headers: { Authorization: "Bearer zzz" }, password: "p" }),
    });
    expect(json).not.toContain("zzz");
    expect(JSON.parse(json).errorType.category).toBe("HTTP_AUTH");
    const text = await call("analisar_mensagem_erro", { payloadLog: "falhou com Bearer abc.def e senha='x1'" });
    expect(text).not.toContain("abc.def");
  });
});
