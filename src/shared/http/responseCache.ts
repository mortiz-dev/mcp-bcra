import { DomainApiError } from "./errors.js";

const CACHEABLE_JSON_EXACT_PATHS = new Set([
  "/cheques/v1.0/entidades",
  "/estadisticascambiarias/v1.0/Maestros/Divisas",
  "/estadisticascambiarias/v1.0/Cotizaciones",
  "/estadisticas/v4.0/Monetarias",
  "/estadisticas/v4.0/metodologia",
]);

const CACHEABLE_JSON_PREFIXES = [
  "/estadisticascambiarias/v1.0/Cotizaciones/",
  "/estadisticas/v4.0/Monetarias/",
  "/transparencia/v1.0/",
];

const CACHEABLE_DOCUMENT_PREFIX = "/archivos/Pdfs/PublicacionesEstadisticas/";

export const isCacheableBcraPath = (
  format: "json" | "document",
  path: string,
): boolean => {
  if (format === "document") {
    return path.startsWith(CACHEABLE_DOCUMENT_PREFIX);
  }
  return (
    CACHEABLE_JSON_EXACT_PATHS.has(path) ||
    CACHEABLE_JSON_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
};

export const buildCacheKey = (
  format: "json" | "document",
  url: URL,
  locale?: string,
  allowEmptyBody?: boolean,
): string => {
  const params = [...url.searchParams.entries()].sort(([ak, av], [bk, bv]) =>
    ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
  );
  return JSON.stringify([
    format,
    url.origin,
    url.pathname,
    params,
    locale ?? "",
    Boolean(allowEmptyBody),
  ]);
};

export type CacheResult = {
  value: unknown;
  bytes: number;
};

type CacheEntry = {
  value: unknown;
  bytes: number;
  expiresAt: number;
};

type InFlightEntry = {
  controller: AbortController;
  subscribers: Set<{ deadline: number }>;
  promise: Promise<CacheResult>;
};

export type ResponseCacheOptions = {
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  now?: () => number;
};

export type CacheCallerOptions = {
  signal?: AbortSignal;
  timeoutMs: number;
};

const cancelledError = (): DomainApiError =>
  new DomainApiError({
    kind: "CANCELLED",
    message: "BCRA API request was cancelled",
    source: "bcra",
  });

const timeoutError = (timeoutMs: number): DomainApiError =>
  new DomainApiError({
    kind: "TIMEOUT",
    message: `BCRA API timed out after ${timeoutMs}ms. HTTP 429, 502, 503 and 504 are retried; a timeout is not. Retry the call or set BCRA_HTTP_TIMEOUT_MS up to 60000.`,
    source: "bcra",
  });

const cloneValue = (value: unknown, format: "json" | "document"): unknown => {
  if (format === "document" && value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  return structuredClone(value);
};

export class ResponseCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private totalBytes = 0;

  constructor(options: ResponseCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
    this.maxBytes = options.maxBytes;
    this.now = options.now ?? Date.now;
  }

  private deleteEntry(key: string, entry: CacheEntry): void {
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
  }

  private readEntry(key: string): { hit: true; value: unknown } | { hit: false } {
    const entry = this.entries.get(key);
    if (!entry) {
      return { hit: false };
    }
    if (entry.expiresAt <= this.now()) {
      this.deleteEntry(key, entry);
      return { hit: false };
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { hit: true, value: entry.value };
  }

  private writeEntry(key: string, value: unknown, bytes: number): void {
    if (this.ttlMs <= 0 || this.maxEntries <= 0 || bytes > this.maxBytes) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.deleteEntry(key, existing);
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.totalBytes + bytes > this.maxBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.deleteEntry(oldestKey, oldest);
      }
    }
    this.entries.set(key, {
      value,
      bytes,
      expiresAt: this.now() + this.ttlMs,
    });
    this.totalBytes += bytes;
  }

  async getOrFetch(
    key: string,
    format: "json" | "document",
    caller: CacheCallerOptions,
    loader: (signal: AbortSignal, retryDeadline: () => number) => Promise<CacheResult>,
  ): Promise<unknown> {
    if (caller.signal?.aborted) {
      throw cancelledError();
    }

    const cached = this.readEntry(key);
    if (cached.hit) {
      return cloneValue(cached.value, format);
    }

    const subscriber = { deadline: this.now() + caller.timeoutMs };
    let shared = this.inFlight.get(key);
    if (!shared) {
      const controller = new AbortController();
      const subscribers = new Set([subscriber]);
      const retryDeadline = () => {
        let latest = 0;
        for (const { deadline } of subscribers) {
          latest = Math.max(latest, deadline);
        }
        return latest;
      };
      const created: InFlightEntry = {
        controller,
        subscribers,
        promise: loader(controller.signal, retryDeadline)
          .then((result) => {
            if (!controller.signal.aborted) {
              this.writeEntry(key, cloneValue(result.value, format), result.bytes);
            }
            return result;
          })
          .finally(() => {
            if (this.inFlight.get(key) === created) {
              this.inFlight.delete(key);
            }
          }),
      };
      created.promise.catch(() => {});
      this.inFlight.set(key, created);
      shared = created;
    } else {
      shared.subscribers.add(subscriber);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        caller.signal?.removeEventListener("abort", onAbort);
      };
      const unsubscribe = () => {
        if (settled) {
          return false;
        }
        settled = true;
        cleanup();
        shared.subscribers.delete(subscriber);
        return true;
      };
      const rejectCaller = (error: DomainApiError) => {
        if (!unsubscribe()) {
          return;
        }
        if (shared.subscribers.size === 0) {
          if (this.inFlight.get(key) === shared) {
            this.inFlight.delete(key);
          }
          shared.controller.abort();
        }
        reject(error);
      };
      const onAbort = () => rejectCaller(cancelledError());
      const timer = setTimeout(() => {
        rejectCaller(timeoutError(caller.timeoutMs));
      }, caller.timeoutMs);
      caller.signal?.addEventListener("abort", onAbort, { once: true });

      shared.promise.then(
        (result) => {
          if (!unsubscribe()) {
            return;
          }
          resolve(cloneValue(result.value, format));
        },
        (error) => {
          if (!unsubscribe()) {
            return;
          }
          reject(error);
        },
      );
    });
  }
}
