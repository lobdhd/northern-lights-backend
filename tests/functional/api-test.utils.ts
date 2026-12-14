import { randomBytes } from "node:crypto";
import { expect } from "vitest";

export const baseUrl = (process.env.NL_TEST_BASE_URL ?? "http://127.0.0.1:4001")
  .replace(/\/+$/, "");

export const adminToken = process.env.NL_TEST_ADMIN_TOKEN?.trim() ?? "";
export const studentToken = process.env.NL_TEST_STUDENT_TOKEN?.trim() ?? "";
export const psychologistToken = process.env.NL_TEST_PSYCHOLOGIST_TOKEN?.trim() ?? "";
export const writesEnabled = process.env.NL_TEST_ALLOW_WRITES === "ISOLATED_DB_ONLY";

export const unknownId = "00000000-0000-4000-8000-000000000001";

export interface ApiEnvelope<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message?: string;
  };
}

export interface ApiResult<T = unknown> {
  status: number;
  body: ApiEnvelope<T>;
  headers: Headers;
}

export interface Page<T> {
  items: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  token?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  origin?: string;
}

export async function api<T = unknown>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const url = new URL(`/api/v1${path}`, `${baseUrl}/`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  const headers = new Headers({ Accept: "application/json" });
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }
  if (options.origin) {
    headers.set("Origin", options.origin);
  }

  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(20_000),
  });

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new Error(
      `${options.method ?? "GET"} ${path}: сервер вернул ${response.status} ` +
        `без JSON. Проверьте ${baseUrl} и порядок монтирования роутеров.`,
    );
  }

  return {
    status: response.status,
    body: (await response.json()) as ApiEnvelope<T>,
    headers: response.headers,
  };
}

export function expectOk<T = unknown>(result: ApiResult<unknown>, status = 200): T {
  expect(
    result.status,
    `Ожидался HTTP ${status}, получен ${result.status}: ` +
      `${result.body.error?.code ?? "unknown"} ${result.body.error?.message ?? ""}`,
  ).toBe(status);
  expect(result.body.success).toBe(true);
  expect(result.body.data).toBeDefined();
  return result.body.data as T;
}

export function expectError(
  result: ApiResult,
  status: number,
  errorCode?: string,
): void {
  expect(
    result.status,
    `Ожидался HTTP ${status}, получен ${result.status}: ` +
      `${result.body.error?.code ?? "unknown"}`,
  ).toBe(status);
  expect(result.body.success).toBe(false);
  expect(result.body.error?.code).toEqual(expect.any(String));
  if (errorCode) {
    expect(result.body.error?.code).toBe(errorCode);
  }
}

export function expectPage<T>(result: ApiResult<unknown>): Page<T> {
  const data = expectOk(result) as Page<T>;
  expect(Array.isArray(data.items)).toBe(true);
  expect(data.pagination.page).toBeGreaterThan(0);
  expect(data.pagination.limit).toBeGreaterThan(0);
  expect(data.pagination.total).toBeGreaterThanOrEqual(0);
  return data;
}

export function nonce(): string {
  return randomBytes(5).toString("hex");
}

/**
 * Намеренно запрещаем запись в обычный сервер 4001.
 * Порт 4011 должен быть запущен отдельно с тестовой MySQL.
 * Это страховка, но НЕ доказательство, что сервер подключён именно к тестовой БД.
 */
export function assertIsolatedWriteTarget(): void {
  if (!writesEnabled) {
    throw new Error(
      "Включите NL_TEST_ALLOW_WRITES=ISOLATED_DB_ONLY только для тестовой БД.",
    );
  }

  const url = new URL(baseUrl);
  const localHost = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "http:" || !localHost || url.port !== "4011") {
    throw new Error(
      "Запись разрешена только через http://127.0.0.1:4011. " +
        "Запустите второй backend с отдельной тестовой БД на порту 4011.",
    );
  }
}
