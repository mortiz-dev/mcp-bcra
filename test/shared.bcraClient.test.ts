import { afterEach, describe, expect, it, vi } from "vitest";
import { createBcraHttpClient } from "../src/shared/http/bcraClient.js";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.BCRA_HTTP_TIMEOUT_MS;
  delete process.env.BCRA_HTTP_MAX_RESPONSE_BYTES;
  delete process.env.BCRA_HTTP_MAX_CONCURRENCY;
  delete process.env.BCRA_HTTP_RATE_LIMIT_PER_SECOND;
  delete process.env.BCRA_CACHE_TTL_MS;
});

const clientWith = (
  fetchFn: typeof fetch,
  overrides: Parameters<typeof createBcraHttpClient>[0] = {},
) =>
  createBcraHttpClient({
    fetchFn,
    minIntervalMs: 0,
    maxRetries: 0,
    ...overrides,
  });

describe("BcraHttpClient", () => {
  it("downloads a bounded XLSX from the fixed BCRA document origin", async () => {
    const bytes = new Uint8Array([80, 75, 3, 4]);
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(bytes, { status: 200 }));
    const client = clientWith(fetchFn);

    await expect(client.getDocument("/archivos/file.xlsx")).resolves.toEqual(bytes);
    expect(String(fetchFn.mock.calls[0]?.[0])).toBe(
      "https://www.bcra.gob.ar/archivos/file.xlsx",
    );
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    });
  });

  it("rejects oversized or external document responses", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new Uint8Array(5), { status: 200 }));
    const client = clientWith(fetchFn, { maxResponseBytes: 4 });
    await expect(client.getDocument("/file.xlsx")).rejects.toMatchObject({
      kind: "UPSTREAM_RESPONSE_TOO_LARGE",
    });
    await expect(client.getDocument("//evil.example/file.xlsx")).rejects.toMatchObject({
      kind: "INVALID_REQUEST_PATH",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("builds only the BCRA URL and forwards query, locale and safe fetch options", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    const client = clientWith(fetchFn);

    await expect(
      client.getJson(
        "/estadisticas/v4.0/Monetarias/1",
        { desde: "2024-01-01", limit: 10 },
        { locale: "en-US" },
      ),
    ).resolves.toEqual({ ok: true });

    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/1?desde=2024-01-01&limit=10",
    );
    expect(init).toMatchObject({
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "application/json",
        "Accept-Language": "en-US",
        "User-Agent": "mcp-bcra/2.0.0",
      },
    });
  });

  it.each([
    "https://evil.example/data",
    "http://api.bcra.gob.ar/data",
    "//evil.example/data",
    "/safe\\evil",
    "/safe#fragment",
    "relative/path",
  ])("rejects unsafe request path %s before fetch", async (path) => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(clientWith(fetchFn).getJson(path)).rejects.toMatchObject({
      kind: "INVALID_REQUEST_PATH",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects redirects without following Location", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example" },
      }),
    );
    await expect(clientWith(fetchFn).getJson("/redirect")).rejects.toMatchObject({
      kind: "UPSTREAM_REDIRECT",
      statusCode: 302,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("classifies an empty non-2xx body as HTTP_ERROR with status-specific guidance", async () => {
    const fetch404 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 404 }));
    await expect(clientWith(fetch404).getJson("/missing")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      statusCode: 404,
      message: expect.stringContaining("no records found"),
    });

    const fetch400 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 400 }));
    await expect(clientWith(fetch400).getJson("/bad")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      statusCode: 400,
      message: expect.stringContaining("Verify the parameters"),
    });

    const fetch503 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));
    await expect(clientWith(fetch503).getJson("/unavailable")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      statusCode: 503,
      message: expect.stringContaining("retried up to"),
    });
  });

  it("bounds non-JSON error details while retaining HTTP_ERROR", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("upstream failed", { status: 500 }));
    await expect(clientWith(fetchFn).getJson("/failed")).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      details: { body: "upstream failed" },
    });
  });

  it("distinguishes invalid JSON and an empty successful body", async () => {
    const invalidFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("not-json", { status: 200 }));
    await expect(clientWith(invalidFetch).getJson("/invalid")).rejects.toMatchObject({
      kind: "UPSTREAM_INVALID_JSON",
    });

    const emptyFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    await expect(clientWith(emptyFetch).getJson("/empty")).rejects.toMatchObject({
      kind: "UPSTREAM_EMPTY_BODY",
    });
    await expect(
      clientWith(emptyFetch).getJson("/empty", undefined, {
        allowEmptyBody: true,
      }),
    ).resolves.toBeNull();
  });

  it("rejects a response whose Content-Length exceeds the byte limit", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: { "Content-Length": "100" },
      }),
    );
    await expect(
      clientWith(fetchFn, { maxResponseBytes: 10 }).getJson("/large"),
    ).rejects.toMatchObject({ kind: "UPSTREAM_RESPONSE_TOO_LARGE" });
  });

  it("counts streamed UTF-8 bytes even without Content-Length", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('"áááá"'));
        controller.close();
      },
    });
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(stream, { status: 200 }));
    await expect(
      clientWith(fetchFn, { maxResponseBytes: 5 }).getJson("/large"),
    ).rejects.toMatchObject({ kind: "UPSTREAM_RESPONSE_TOO_LARGE" });
  });

  it("distinguishes external cancellation from timeout", async () => {
    const blockingFetch = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(init.signal.reason);
            return;
          }
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const controller = new AbortController();
    const cancelled = clientWith(blockingFetch).getJson("/blocked", undefined, {
      signal: controller.signal,
      timeoutMs: 500,
    });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ kind: "CANCELLED" });

    const timedOut = clientWith(blockingFetch).getJson("/blocked", undefined, {
      timeoutMs: 5,
    });
    await expect(timedOut).rejects.toMatchObject({ kind: "TIMEOUT" });
  });

  it.each([
    { joinAfter: 0, secondBudget: 150 },
    { joinAfter: 40, secondBudget: 50 },
  ])(
    "preserves a shared caller's $secondBudget ms from its own start at $joinAfter ms",
    async ({ joinAfter, secondBudget }) => {
      vi.useFakeTimers();
      try {
        const fetchFn = vi.fn<typeof fetch>().mockImplementation(
          (_url, init) =>
            new Promise<Response>((resolve, reject) => {
              init?.signal?.addEventListener("abort", () =>
                reject(init.signal?.reason),
              );
              setTimeout(() => resolve(Response.json({ ok: true })), 80);
            }),
        );
        const client = clientWith(fetchFn, { timeoutMs: 50, cacheTtlMs: 1_000 });
        const path = "/cheques/v1.0/entidades";
        const first = client.getJson(path);
        await vi.advanceTimersByTimeAsync(joinAfter);
        const second = client.getJson(path, undefined, { timeoutMs: secondBudget });
        const results = Promise.allSettled([first, second]);
        await vi.advanceTimersByTimeAsync(80 - joinAfter);
        expect(await results).toMatchObject([
          { status: "rejected", reason: { kind: "TIMEOUT" } },
          { status: "fulfilled", value: { ok: true } },
        ]);
        expect(fetchFn).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("retries while a shared subscriber can still cover Retry-After", async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
        )
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const client = clientWith(fetchFn, {
        timeoutMs: 50,
        maxRetries: 1,
        cacheTtlMs: 1_000,
      });
      const path = "/cheques/v1.0/entidades";
      const results = Promise.allSettled([
        client.getJson(path),
        client.getJson(path, undefined, { timeoutMs: 1_500 }),
      ]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await results).toMatchObject([
        { status: "rejected", reason: { kind: "TIMEOUT" } },
        { status: "fulfilled", value: { ok: true } },
      ]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a pre-aborted request without starting fetch", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort();
    await expect(
      clientWith(fetchFn).getJson("/cancelled", undefined, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: "CANCELLED" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("maps unexpected fetch failures to NETWORK_ERROR", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("connection failed"));
    await expect(clientWith(fetchFn).getJson("/network")).rejects.toMatchObject({
      kind: "NETWORK_ERROR",
      message: "connection failed",
    });
  });

  it("retries only configured transient statuses and honors attempt bound", async () => {
    const transientFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("{}", {
          status: 503,
          headers: { "Retry-After": "0" },
        }),
      )
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    await expect(
      clientWith(transientFetch, { maxRetries: 1 }).getJson("/retry"),
    ).resolves.toEqual({ ok: true });
    expect(transientFetch).toHaveBeenCalledTimes(2);

    const permanentFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 500 }));
    await expect(
      clientWith(permanentFetch, { maxRetries: 2 }).getJson("/no-retry"),
    ).rejects.toMatchObject({ kind: "HTTP_ERROR", statusCode: 500 });
    expect(permanentFetch).toHaveBeenCalledTimes(1);
  });

  it("caps untrusted Retry-After values and never retries past the deadline", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", {
        status: 429,
        headers: { "Retry-After": "999999999999999999999" },
      }),
    );
    await expect(
      clientWith(fetchFn, { maxRetries: 1 }).getJson("/rate-limited", undefined, {
        timeoutMs: 100,
      }),
    ).rejects.toMatchObject({
      kind: "HTTP_ERROR",
      statusCode: 429,
      retryAfterMs: 60_000,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("enforces concurrency and queue bounds", async () => {
    let resolveFirst: ((response: Response) => void) | undefined;
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(new Response("{}", { status: 200 }));
    const client = clientWith(fetchFn, {
      maxConcurrency: 1,
      maxQueue: 1,
      timeoutMs: 1_000,
    });

    const first = client.getJson("/one");
    const second = client.getJson("/two");
    const third = client.getJson("/three");
    await expect(third).rejects.toMatchObject({ kind: "OVERLOADED" });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    resolveFirst?.(new Response("{}", { status: 200 }));
    await expect(first).resolves.toEqual({});
    await expect(second).resolves.toEqual({});
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("caches allowlisted public endpoints and never caches personal or reported-check paths", async () => {
    const fetchPublic = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () => new Response('{"status":200,"results":[]}', { status: 200 }),
      );
    const cachedClient = clientWith(fetchPublic, { cacheTtlMs: 60_000 });
    await cachedClient.getJson("/cheques/v1.0/entidades");
    await cachedClient.getJson("/cheques/v1.0/entidades");
    expect(fetchPublic).toHaveBeenCalledTimes(1);

    await cachedClient.getJson("/CentralDeDeudores/v1.0/Deudas/20123456789");
    await cachedClient.getJson("/CentralDeDeudores/v1.0/Deudas/20123456789");
    expect(fetchPublic).toHaveBeenCalledTimes(3);

    await cachedClient.getJson("/cheques/v1.0/denunciados/11/000123");
    await cachedClient.getJson("/cheques/v1.0/denunciados/11/000123");
    expect(fetchPublic).toHaveBeenCalledTimes(5);

    process.env.BCRA_CACHE_TTL_MS = "0";
    const uncachedClient = clientWith(fetchPublic);
    await uncachedClient.getJson("/cheques/v1.0/entidades");
    await uncachedClient.getJson("/cheques/v1.0/entidades");
    expect(fetchPublic).toHaveBeenCalledTimes(7);
  });
});
