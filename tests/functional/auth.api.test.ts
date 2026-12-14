import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";

// Функциональные проверки реального HTTP API Northern Lights.
// По умолчанию тесты не создают и не удаляют записи в базе данных.
const baseUrl = (process.env.AUTH_TEST_BASE_URL ?? process.env.NL_TEST_BASE_URL ?? "http://127.0.0.1:4001").replace(/\/$/, "");
const allowWrites = process.env.AUTH_TEST_ALLOW_WRITES === "TEST_DATABASE_ONLY";

interface ApiUser {
  id: string;
  username: string;
  role: string;
  mfaEnabled: boolean;
}

interface RegistrationOptions {
  policyVersion: string;
  groups: Array<{
    id: string;
    code: string;
    specialty: { id: string; name: string };
  }>;
}

interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

interface HttpResult<T> {
  status: number;
  body: ApiResponse<T>;
  headers: Headers;
}

async function request<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    json?: unknown;
    cookie?: string;
    token?: string;
    origin?: string;
  } = {},
): Promise<HttpResult<T>> {
  const headers = new Headers({ Accept: "application/json" });

  if (options.json !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.cookie) {
    headers.set("Cookie", options.cookie);
  }
  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }
  if (options.origin) {
    headers.set("Origin", options.origin);
  }

  const response = await fetch(`${baseUrl}/api/v1/auth${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.json === undefined ? undefined : JSON.stringify(options.json),
    signal: AbortSignal.timeout(15_000),
  });

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new Error(
      `API вернул не JSON: ${response.status} ${response.statusText}. ` +
        `Проверьте AUTH_TEST_BASE_URL=${baseUrl} и запущенный backend.`,
    );
  }

  const body = (await response.json()) as ApiResponse<T>;
  return {
    status: response.status,
    body,
    headers: response.headers,
  };
}

function extractCookie(headers: Headers): string {
  const setCookie = headers.get("set-cookie");
  expect(setCookie, "Backend должен установить HttpOnly refresh-cookie").toBeTruthy();

  const pair = setCookie?.split(";")[0];
  expect(pair).toMatch(/^(nl_refresh|__Secure-nl_refresh)=\S+$/);
  return pair as string;
}

function safeWriteTarget(): void {
  const url = new URL(baseUrl);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);

  if (url.protocol !== "http:" || !local || url.port !== "4001") {
    throw new Error(
      "Запись разрешена только в локальный API http://127.0.0.1:4001. " +
        "Запустите backend с отдельной тестовой MySQL-базой.",
    );
  }
}

describe("Northern Lights / Auth API — функциональное тестирование", () => {
  test("GET /registration-options: возвращает версию политики и группы", async () => {
    const result = await request<RegistrationOptions>("/registration-options");

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.data?.policyVersion).toEqual(expect.any(String));
    expect(result.body.data?.policyVersion.length).toBeGreaterThan(0);
    expect(Array.isArray(result.body.data?.groups)).toBe(true);
  });

  test("POST /register: отсутствие обязательных полей → 400", async () => {
    const result = await request("/register", {
      method: "POST",
      json: { username: "student_without_required_fields" },
    });

    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("POST /login: отсутствие пароля → 400", async () => {
    const result = await request("/login", {
      method: "POST",
      json: { username: "teststudent" },
    });

    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("VALIDATION_ERROR");
  });

  test("POST /login: неверные учётные данные → 401", async () => {
    const username = `missing_${randomBytes(8).toString("hex")}`;
    const result = await request("/login", {
      method: "POST",
      json: { username, password: "WrongPassword12345!" },
    });

    expect(result.status).toBe(401);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("INVALID_CREDENTIALS");
  });

  test("GET /me: запрос без access-токена → 401", async () => {
    const result = await request("/me");

    expect(result.status).toBe(401);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("UNAUTHORIZED");
  });

  test("POST /refresh: запрос без refresh-cookie → 401", async () => {
    const result = await request("/refresh", { method: "POST" });

    expect(result.status).toBe(401);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("INVALID_SESSION");
  });

  test("POST /login: посторонний Origin → 403", async () => {
    const result = await request("/login", {
      method: "POST",
      json: { username: "teststudent", password: "WrongPassword12345!" },
      origin: "https://unauthorized-origin.invalid",
    });

    expect(result.status).toBe(403);
    expect(result.body.success).toBe(false);
    expect(result.body.error?.code).toBe("ORIGIN_DENIED");
  });

  test.skipIf(!allowWrites)(
    "Регистрация → вход → защищённый маршрут → refresh → logout",
    async () => {
      safeWriteTarget();

      const options = await request<RegistrationOptions>("/registration-options");
      expect(options.status).toBe(200);

      const group = options.body.data?.groups[0];
      if (!group) {
        throw new Error(
          "В ТЕСТОВОЙ БД нет активной учебной группы. " +
            "Создайте специальность и группу, затем повторите тест.",
        );
      }

      const username = `course_${randomBytes(9).toString("hex")}`;
      const password = `CourseTest-${randomBytes(18).toString("base64url")}!`;
      const registration = await request<{ user: ApiUser; recoveryCode: string }>("/register", {
        method: "POST",
        json: {
          username,
          password,
          firstName: "Тестовый",
          lastName: "Студент",
          groupId: group.id,
          acceptPersonalData: true,
          acceptPrivacyPolicy: true,
          acceptTerms: true,
          policyVersion: options.body.data?.policyVersion,
        },
      });

      expect(registration.status).toBe(201);
      expect(registration.body.success).toBe(true);
      expect(registration.body.data?.user.username).toBe(username);
      expect(registration.body.data?.user.role).toBe("STUDENT");
      expect(registration.body.data?.recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const login = await request<{
        accessToken: string;
        expiresIn: number;
        user: ApiUser;
      }>("/login", {
        method: "POST",
        json: { username, password },
      });

      expect(login.status).toBe(200);
      expect(login.body.success).toBe(true);
      expect(login.body.data?.accessToken).toEqual(expect.any(String));
      expect(login.body.data?.user.username).toBe(username);

      const accessToken = login.body.data?.accessToken;
      expect(accessToken).toBeTruthy();
      const loginCookie = extractCookie(login.headers);

      const me = await request<ApiUser>("/me", { token: accessToken });
      expect(me.status).toBe(200);
      expect(me.body.data?.username).toBe(username);

      const refresh = await request<{
        accessToken: string;
        expiresIn: number;
        user: ApiUser;
      }>("/refresh", {
        method: "POST",
        cookie: loginCookie,
      });
      expect(refresh.status).toBe(200);
      expect(refresh.body.data?.accessToken).toEqual(expect.any(String));
      const rotatedCookie = extractCookie(refresh.headers);
      expect(rotatedCookie).not.toBe(loginCookie);

      const logout = await request<{ loggedOut: boolean }>("/logout", {
        method: "POST",
        cookie: rotatedCookie,
      });
      expect(logout.status).toBe(200);
      expect(logout.body.data?.loggedOut).toBe(true);

      const revoked = await request("/me", { token: refresh.body.data?.accessToken });
      expect(revoked.status).toBe(401);
      expect(revoked.body.error?.code).toBe("INVALID_SESSION");
    },
    45_000,
  );
});
