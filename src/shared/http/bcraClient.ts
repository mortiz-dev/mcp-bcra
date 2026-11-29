import { manifest } from "../../manifest.js";
import { DomainApiError, isDomainApiError } from "./errors.js";
import { RequestGate } from "./requestGate.js";
import {
  buildCacheKey,
  type CacheResult,
  isCacheableBcraPath,
  ResponseCache,
} from "./responseCache.js";

export type QueryValue = string | number | boolean | undefined;
export type BcraLocale = "es-AR" | "en-US";
export type BcraApiContext = {
  signal?: AbortSignal;
  idioma?: BcraLocale;
};

export type RequestOptions = {
  timeoutMs?: number;
  allowEmptyBody?: boolean;
  signal?: AbortSignal;
  locale?: BcraLocale;
};

export const toRequestOptions = (
  context?: BcraApiContext,
): RequestOptions | undefined =>
  context ? { signal: context.signal, locale: context.idioma } : undefined;

export type BcraHttpClient = {
  getJson(
    path: string,
    query?: Record<string, QueryValue>,
    opts?: RequestOptions,
  ): Promise<unknown>;
  getDocument?(path: string, opts?: RequestOptions): Promise<Uint8Array>;
};

export type BcraHttpClientConfig = {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxConcurrency?: number;
  minIntervalMs?: number;
  maxRetries?: number;
  maxQueue?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  maxCacheBytes?: number;
  random?: () => number;
  now?: () => number;
};

const BASE_URL = new URL("https://api.bcra.gob.ar");
const DOCUMENT_BASE_URL = new URL("https://www.bcra.gob.ar");
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ERROR_BODY_MAX_BYTES = 32 * 1024;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_RATE_LIMIT_PER_SECOND = 5;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_QUEUE = 32;
const DEFAULT_CACHE_TTL_MS = 300_000;
const MAX_CACHE_TTL_MS = 3_600_000;
const DEFAULT_MAX_CACHE_ENTRIES = 64;
const DEFAULT_MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_RETRY_AFTER_MS = 60_000;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const boundedEnvInt = (
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number => {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value >= minimum && value <= maximum
    ? value
    : fallback;
};

const buildUrl = (
  path: string,
  baseUrl: URL,
  query?: Record<string, QueryValue>,
): URL => {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    path.includes("#")
  ) {
    throw new DomainApiError({
      kind: "INVALID_REQUEST_PATH",
      message: "BCRA requests require a safe relative path",
      source: "mcp-bcra",
    });
  }

  const url = new URL(path, baseUrl);
  if (
    url.protocol !== "https:" ||
    url.origin !== baseUrl.origin ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new DomainApiError({
      kind: "INVALID_REQUEST_PATH",
      message: "BCRA request escaped the configured API origin",
      source: "mcp-bcra",
    });
  }

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
};

const abortableDelay = (delayMs: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

const readBody = async (
  response: Response,
  maxBytes: number,
  truncate: boolean,
): Promise<{ bytes: Uint8Array; truncated: boolean }> => {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    if (truncate) {
      await response.body?.cancel();
      return { bytes: new Uint8Array(), truncated: true };
    }
    await response.body?.cancel();
    throw new DomainApiError({
      kind: "UPSTREAM_RESPONSE_TOO_LARGE",
      message: `BCRA API response exceeded ${maxBytes} bytes`,
      source: "bcra",
      statusCode: response.status,
    });
  }

  if (!response.body) {
    return { bytes: new Uint8Array(), truncated: false };
  }

  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return { bytes: new Uint8Array(Buffer.concat(chunks)), truncated: false };
    }
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      if (truncate) {
        return { bytes: new Uint8Array(Buffer.concat(chunks)), truncated: true };
      }
      throw new DomainApiError({
        kind: "UPSTREAM_RESPONSE_TOO_LARGE",
        message: `BCRA API response exceeded ${maxBytes} bytes`,
        source: "bcra",
        statusCode: response.status,
      });
    }
    chunks.push(value);
  }
};

const parseRetryAfter = (
  value: string | null,
  now: () => number,
): number | undefined => {
  if (!value) {
    return undefined;
  }
  if (/^\d+$/.test(value.trim())) {
    const milliseconds = Number(value.trim()) * 1000;
    return Number.isFinite(milliseconds)
      ? Math.min(milliseconds, MAX_RETRY_AFTER_MS)
      : MAX_RETRY_AFTER_MS;
  }
  const at = Date.parse(value);
  return Number.isFinite(at)
    ? Math.min(Math.max(0, at - now()), MAX_RETRY_AFTER_MS)
    : undefined;
};

const readHttpErrorDetails = async (response: Response): Promise<unknown> => {
  try {
    const { bytes, truncated } = await readBody(response, ERROR_BODY_MAX_BYTES, true);
    if (truncated) {
      return { truncated: true };
    }
    if (bytes.length === 0) {
      return undefined;
    }
    const text = new TextDecoder().decode(bytes);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return { body: text };
    }
  } catch {
    return undefined;
  }
};

const formatHttpErrorMessage = (
  status: number,
  attempt: number,
  maxRetries: number,
): string => {
  if (RETRYABLE_STATUSES.has(status)) {
    const retried = attempt > 0 ? ` after ${attempt} retries` : "";
    return `BCRA API returned HTTP ${status}${retried}. HTTP 429, 502, 503 and 504 are retried up to ${maxRetries} times.`;
  }
  if (status === 404) {
    return "BCRA API returned HTTP 404 (no records found for the requested identifier, date or parameters).";
  }
  if (status >= 400 && status < 500) {
    return `BCRA API rejected the request with HTTP ${status}. Verify the parameters or date range.`;
  }
  return `BCRA API returned HTTP ${status}.`;
};

export const createBcraHttpClient = (
  config: BcraHttpClientConfig = {},
): BcraHttpClient => {
  const timeoutMs =
    config.timeoutMs ??
    boundedEnvInt("BCRA_HTTP_TIMEOUT_MS", DEFAULT_TIMEOUT_MS, 100, 60_000);
  const maxResponseBytes =
    config.maxResponseBytes ??
    boundedEnvInt(
      "BCRA_HTTP_MAX_RESPONSE_BYTES",
      DEFAULT_MAX_RESPONSE_BYTES,
      64 * 1024,
      10 * 1024 * 1024,
    );
  const maxConcurrency =
    config.maxConcurrency ??
    boundedEnvInt("BCRA_HTTP_MAX_CONCURRENCY", DEFAULT_MAX_CONCURRENCY, 1, 16);
  const ratePerSecond = boundedEnvInt(
    "BCRA_HTTP_RATE_LIMIT_PER_SECOND",
    DEFAULT_RATE_LIMIT_PER_SECOND,
    1,
    20,
  );
  const minIntervalMs = config.minIntervalMs ?? Math.ceil(1000 / ratePerSecond);
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  const cacheTtlMs =
    config.cacheTtlMs ??
    boundedEnvInt("BCRA_CACHE_TTL_MS", DEFAULT_CACHE_TTL_MS, 0, MAX_CACHE_TTL_MS);
  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const random = config.random ?? Math.random;
  const now = config.now ?? Date.now;
  const gate = new RequestGate({
    maxConcurrency,
    minIntervalMs,
    maxQueue: config.maxQueue ?? DEFAULT_MAX_QUEUE,
    now,
  });
  const cache = new ResponseCache({
    ttlMs: cacheTtlMs,
    maxEntries: config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES,
    maxBytes: config.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES,
    now,
  });

  const executeRequest = async (
    url: URL,
    format: "json" | "document",
    timeout: number | (() => number),
    externalSignal: AbortSignal | undefined,
    opts?: RequestOptions,
  ): Promise<CacheResult> => {
    // Shared requests use subscriber timers and consult their deadlines before retrying.
    const deadlineAt = typeof timeout === "number" ? now() + timeout : timeout;
    const controller = new AbortController();
    let abortKind: "TIMEOUT" | "CANCELLED" | undefined;
    const onExternalAbort = () => {
      if (!abortKind) {
        abortKind = "CANCELLED";
        controller.abort(externalSignal?.reason);
      }
    };
    if (externalSignal?.aborted) {
      onExternalAbort();
    } else {
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timer =
      typeof timeout === "number"
        ? setTimeout(() => {
            if (!abortKind) {
              abortKind = "TIMEOUT";
              controller.abort(new Error("BCRA request deadline exceeded"));
            }
          }, timeout)
        : undefined;

    try {
      for (let attempt = 0; ; attempt += 1) {
        const release = await gate.acquire(controller.signal);
        let slotReleased = false;
        const releaseSlot = () => {
          if (!slotReleased) {
            slotReleased = true;
            release();
          }
        };
        let response: Response;
        try {
          response = await fetchFn(url, {
            method: "GET",
            headers: {
              Accept:
                format === "json"
                  ? "application/json"
                  : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "User-Agent": `${manifest.name}/${manifest.version}`,
              ...(opts?.locale ? { "Accept-Language": opts.locale } : {}),
            },
            redirect: "manual",
            signal: controller.signal,
          });

          if (REDIRECT_STATUSES.has(response.status)) {
            await response.body?.cancel();
            throw new DomainApiError({
              kind: "UPSTREAM_REDIRECT",
              message: `BCRA API returned an unexpected redirect (${response.status})`,
              source: "bcra",
              statusCode: response.status,
            });
          }

          if (RETRYABLE_STATUSES.has(response.status) && attempt < maxRetries) {
            const retryAfterMs = parseRetryAfter(
              response.headers.get("retry-after"),
              now,
            );
            const exponentialMs = 250 * 2 ** attempt;
            const delayMs =
              retryAfterMs ?? Math.round(exponentialMs * (0.5 + random() / 2));
            await response.body?.cancel();
            releaseSlot();
            const retryDeadline =
              typeof deadlineAt === "function" ? deadlineAt() : deadlineAt;
            if (delayMs >= retryDeadline - now()) {
              throw new DomainApiError({
                kind: "HTTP_ERROR",
                message: `BCRA API returned HTTP ${response.status}`,
                source: "bcra",
                statusCode: response.status,
                retryAfterMs: delayMs,
              });
            }
            await abortableDelay(delayMs, controller.signal);
            continue;
          }

          if (!response.ok) {
            const details = await readHttpErrorDetails(response);
            throw new DomainApiError({
              kind: "HTTP_ERROR",
              message: formatHttpErrorMessage(response.status, attempt, maxRetries),
              source: "bcra",
              statusCode: response.status,
              details,
              retryAfterMs: parseRetryAfter(response.headers.get("retry-after"), now),
            });
          }

          const { bytes } = await readBody(response, maxResponseBytes, false);
          if (bytes.length === 0) {
            if (opts?.allowEmptyBody) {
              return { value: null, bytes: 0 };
            }
            throw new DomainApiError({
              kind: "UPSTREAM_EMPTY_BODY",
              message: "BCRA API returned an empty response body",
              source: "bcra",
              statusCode: response.status,
            });
          }
          if (format === "document") {
            return { value: bytes, bytes: bytes.byteLength };
          }
          try {
            return {
              value: JSON.parse(new TextDecoder().decode(bytes)) as unknown,
              bytes: bytes.byteLength,
            };
          } catch {
            throw new DomainApiError({
              kind: "UPSTREAM_INVALID_JSON",
              message: "BCRA API returned invalid JSON",
              source: "bcra",
              statusCode: response.status,
            });
          }
        } finally {
          releaseSlot();
        }
      }
    } catch (error) {
      if (abortKind) {
        throw new DomainApiError({
          kind: abortKind,
          message:
            abortKind === "TIMEOUT"
              ? `BCRA API timed out after ${timeout}ms. HTTP 429, 502, 503 and 504 are retried; a timeout is not. Retry the call or set BCRA_HTTP_TIMEOUT_MS up to 60000.`
              : "BCRA API request was cancelled",
          source: "bcra",
        });
      }
      if (isDomainApiError(error)) {
        throw error;
      }
      throw new DomainApiError({
        kind: "NETWORK_ERROR",
        message: error instanceof Error ? error.message : "Unknown network error",
        source: "bcra",
      });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  };

  const request = async (
    path: string,
    baseUrl: URL,
    format: "json" | "document",
    query?: Record<string, QueryValue>,
    opts?: RequestOptions,
  ): Promise<unknown | Uint8Array> => {
    const url = buildUrl(path, baseUrl, query);
    const requestTimeoutMs = opts?.timeoutMs ?? timeoutMs;
    if (cacheTtlMs > 0 && isCacheableBcraPath(format, url.pathname)) {
      const key = buildCacheKey(format, url, opts?.locale, opts?.allowEmptyBody);
      return cache.getOrFetch(
        key,
        format,
        { signal: opts?.signal, timeoutMs: requestTimeoutMs },
        (sharedSignal, retryDeadline) =>
          executeRequest(url, format, retryDeadline, sharedSignal, opts),
      );
    }
    const result = await executeRequest(
      url,
      format,
      requestTimeoutMs,
      opts?.signal,
      opts,
    );
    return result.value;
  };

  return {
    getJson(path, query, opts): Promise<unknown> {
      return request(path, BASE_URL, "json", query, opts);
    },
    async getDocument(path, opts): Promise<Uint8Array> {
      const data = await request(path, DOCUMENT_BASE_URL, "document", undefined, opts);
      if (!(data instanceof Uint8Array)) {
        throw new DomainApiError({
          kind: "UPSTREAM_SCHEMA_MISMATCH",
          message: "BCRA document response was not binary",
          source: "bcra",
        });
      }
      return data;
    },
  };
};

export default createBcraHttpClient;
