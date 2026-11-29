import { describe, expect, it, vi } from "vitest";
import { DomainApiError } from "../src/shared/http/errors.js";
import {
  buildCacheKey,
  isCacheableBcraPath,
  ResponseCache,
} from "../src/shared/http/responseCache.js";

describe("responseCache helpers", () => {
  it("allowlists only public non-personal BCRA paths", () => {
    expect(isCacheableBcraPath("json", "/cheques/v1.0/entidades")).toBe(true);
    expect(
      isCacheableBcraPath("json", "/estadisticascambiarias/v1.0/Maestros/Divisas"),
    ).toBe(true);
    expect(
      isCacheableBcraPath("json", "/estadisticascambiarias/v1.0/Cotizaciones"),
    ).toBe(true);
    expect(
      isCacheableBcraPath("json", "/estadisticascambiarias/v1.0/Cotizaciones/USD"),
    ).toBe(true);
    expect(isCacheableBcraPath("json", "/estadisticas/v4.0/Monetarias")).toBe(true);
    expect(isCacheableBcraPath("json", "/estadisticas/v4.0/Monetarias/30")).toBe(true);
    expect(isCacheableBcraPath("json", "/estadisticas/v4.0/metodologia")).toBe(true);
    expect(isCacheableBcraPath("json", "/transparencia/v1.0/PlazosFijos")).toBe(true);
    expect(
      isCacheableBcraPath(
        "document",
        "/archivos/Pdfs/PublicacionesEstadisticas/Listado%20API_Series.xlsx",
      ),
    ).toBe(true);

    expect(
      isCacheableBcraPath("json", "/CentralDeDeudores/v1.0/Deudas/20123456789"),
    ).toBe(false);
    expect(
      isCacheableBcraPath(
        "json",
        "/CentralDeDeudores/v1.0/Deudas/Historicas/20123456789",
      ),
    ).toBe(false);
    expect(
      isCacheableBcraPath(
        "json",
        "/CentralDeDeudores/v1.0/Deudas/ChequesRechazados/20123456789",
      ),
    ).toBe(false);
    expect(isCacheableBcraPath("json", "/cheques/v1.0/denunciados/11/000123")).toBe(
      false,
    );
    expect(isCacheableBcraPath("json", "/unknown/path")).toBe(false);
    expect(isCacheableBcraPath("document", "/other/file.xlsx")).toBe(false);
  });

  it("canonicalizes cache keys regardless of query param order", () => {
    const first = new URL(
      "https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/1?hasta=2026-10-10&desde=2026-10-01",
    );
    const second = new URL(
      "https://api.bcra.gob.ar/estadisticas/v4.0/Monetarias/1?desde=2026-10-01&hasta=2026-10-10",
    );
    expect(buildCacheKey("json", first, "es-AR", false)).toBe(
      buildCacheKey("json", second, "es-AR", false),
    );
    expect(buildCacheKey("json", first, "en-US", false)).not.toBe(
      buildCacheKey("json", first, "es-AR", false),
    );
  });
});

describe("ResponseCache", () => {
  it("expires entries after TTL, evicts LRU by count and bytes, and isolates clones", async () => {
    let clock = 1_000;
    const cache = new ResponseCache({
      ttlMs: 100,
      maxEntries: 2,
      maxBytes: 20,
      now: () => clock,
    });
    const loaderA = vi.fn().mockResolvedValue({ value: { nested: [1] }, bytes: 10 });
    const first = (await cache.getOrFetch(
      "a",
      "json",
      { timeoutMs: 1_000 },
      loaderA,
    )) as { nested: number[] };
    first.nested.push(999);

    const second = (await cache.getOrFetch(
      "a",
      "json",
      { timeoutMs: 1_000 },
      loaderA,
    )) as { nested: number[] };
    expect(second).toEqual({ nested: [1] });
    expect(loaderA).toHaveBeenCalledTimes(1);

    clock += 100;
    await cache.getOrFetch("a", "json", { timeoutMs: 1_000 }, loaderA);
    expect(loaderA).toHaveBeenCalledTimes(2);

    const loaderB = vi.fn().mockResolvedValue({ value: { b: 1 }, bytes: 10 });
    const loaderC = vi.fn().mockResolvedValue({ value: { c: 1 }, bytes: 15 });
    await cache.getOrFetch("b", "json", { timeoutMs: 1_000 }, loaderB);
    await cache.getOrFetch("c", "json", { timeoutMs: 1_000 }, loaderC);
    await cache.getOrFetch("a", "json", { timeoutMs: 1_000 }, loaderA);
    expect(loaderA).toHaveBeenCalledTimes(3);

    const binLoader = vi
      .fn()
      .mockResolvedValue({ value: new Uint8Array([1, 2, 3]), bytes: 3 });
    const bytes1 = (await cache.getOrFetch(
      "bin",
      "document",
      { timeoutMs: 1_000 },
      binLoader,
    )) as Uint8Array;
    bytes1[0] = 99;
    const bytes2 = (await cache.getOrFetch(
      "bin",
      "document",
      { timeoutMs: 1_000 },
      binLoader,
    )) as Uint8Array;
    expect(bytes2).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("never caches failed loads", async () => {
    const cache = new ResponseCache({
      ttlMs: 1_000,
      maxEntries: 4,
      maxBytes: 1_000,
    });
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ value: { ok: true }, bytes: 10 });

    await expect(
      cache.getOrFetch("err", "json", { timeoutMs: 1_000 }, loader),
    ).rejects.toThrow("boom");
    await expect(
      cache.getOrFetch("err", "json", { timeoutMs: 1_000 }, loader),
    ).resolves.toEqual({ ok: true });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent in-flight requests and handles partial vs full cancellation", async () => {
    const cache = new ResponseCache({
      ttlMs: 1_000,
      maxEntries: 4,
      maxBytes: 1_000,
    });
    let resolveFetch: ((value: { value: unknown; bytes: number }) => void) | undefined;
    let sharedSignal: AbortSignal | undefined;
    const loader = vi.fn((signal: AbortSignal) => {
      sharedSignal = signal;
      return new Promise<{ value: unknown; bytes: number }>((resolve) => {
        resolveFetch = resolve;
      });
    });

    const controller1 = new AbortController();
    const controller2 = new AbortController();
    const p1 = cache.getOrFetch(
      "shared",
      "json",
      { signal: controller1.signal, timeoutMs: 1_000 },
      loader,
    );
    const p2 = cache.getOrFetch(
      "shared",
      "json",
      { signal: controller2.signal, timeoutMs: 1_000 },
      loader,
    );
    expect(loader).toHaveBeenCalledTimes(1);

    controller1.abort();
    await expect(p1).rejects.toMatchObject({ kind: "CANCELLED" });
    expect(sharedSignal?.aborted).toBe(false);

    resolveFetch?.({ value: { ok: true }, bytes: 10 });
    await expect(p2).resolves.toEqual({ ok: true });

    const allCancelledLoader = vi.fn((signal: AbortSignal) => {
      sharedSignal = signal;
      return new Promise<{ value: unknown; bytes: number }>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(
            new DomainApiError({
              kind: "CANCELLED",
              message: "aborted",
              source: "bcra",
            }),
          );
        });
      });
    });
    const onlyController = new AbortController();
    const pOnly = cache.getOrFetch(
      "only",
      "json",
      { signal: onlyController.signal, timeoutMs: 1_000 },
      allCancelledLoader,
    );
    onlyController.abort();
    await expect(pOnly).rejects.toMatchObject({ kind: "CANCELLED" });
    expect(sharedSignal?.aborted).toBe(true);
  });

  it.each(["CANCELLED", "TIMEOUT"])("starts a fresh load after %s", async (kind) => {
    const cache = new ResponseCache({ ttlMs: 1_000, maxEntries: 2, maxBytes: 100 });
    const abandoned = Promise.withResolvers<{ value: string; bytes: number }>();
    const controller = new AbortController();
    const first = cache.getOrFetch(
      "key",
      "json",
      { signal: controller.signal, timeoutMs: kind === "TIMEOUT" ? 5 : 1_000 },
      () => abandoned.promise,
    );
    if (kind === "CANCELLED") {
      controller.abort();
    }
    await expect(first).rejects.toMatchObject({ kind });

    const retryLoader = vi.fn().mockResolvedValue({ value: "fresh", bytes: 5 });
    const retry = cache.getOrFetch("key", "json", { timeoutMs: 1_000 }, retryLoader);
    expect(retryLoader).toHaveBeenCalledOnce();
    await expect(retry).resolves.toBe("fresh");
    abandoned.resolve({ value: "stale", bytes: 5 });
    await abandoned.promise;
    await expect(
      cache.getOrFetch("key", "json", { timeoutMs: 1_000 }, retryLoader),
    ).resolves.toBe("fresh");
    expect(retryLoader).toHaveBeenCalledOnce();
  });

  it("rejects pre-aborted callers, isolates caller timeouts, and skips oversized cache entries", async () => {
    const cache = new ResponseCache({
      ttlMs: 1_000,
      maxEntries: 2,
      maxBytes: 5,
    });
    const aborted = new AbortController();
    aborted.abort();
    const neverLoader = vi.fn();
    await expect(
      cache.getOrFetch(
        "pre",
        "json",
        { signal: aborted.signal, timeoutMs: 100 },
        neverLoader,
      ),
    ).rejects.toMatchObject({ kind: "CANCELLED" });
    expect(neverLoader).not.toHaveBeenCalled();

    const oversizedLoader = vi
      .fn()
      .mockResolvedValue({ value: { big: true }, bytes: 10 });
    await cache.getOrFetch("big", "json", { timeoutMs: 100 }, oversizedLoader);
    await cache.getOrFetch("big", "json", { timeoutMs: 100 }, oversizedLoader);
    expect(oversizedLoader).toHaveBeenCalledTimes(2);

    let resolveSlow: ((value: { value: unknown; bytes: number }) => void) | undefined;
    const slowLoader = vi.fn(
      () =>
        new Promise<{ value: unknown; bytes: number }>((resolve) => {
          resolveSlow = resolve;
        }),
    );
    const timedOut = cache.getOrFetch("slow", "json", { timeoutMs: 10 }, slowLoader);
    const patient = cache.getOrFetch("slow", "json", { timeoutMs: 2_000 }, slowLoader);
    await expect(timedOut).rejects.toMatchObject({ kind: "TIMEOUT" });
    resolveSlow?.({ value: { ok: true }, bytes: 4 });
    await expect(patient).resolves.toEqual({ ok: true });
  });
});
