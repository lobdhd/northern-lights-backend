import { describe, expect, test } from "vitest";
import {
  adminToken,
  api,
  expectError,
  expectOk,
  expectPage,
  psychologistToken,
  studentToken,
  unknownId,
} from "./api-test.utils.js";

const adminReads = [
  "/users",
  "/students",
  "/specialties",
  "/groups",
  "/psychologists",
  "/categories",
  "/tickets/admin",
  "/tickets/queue",
] as const;

const studentReads = [
  "/students/me",
  "/psychologists/available",
  "/tickets/mine",
] as const;

const psychologistReads = [
  "/psychologists/me",
  "/psychologists/me/workload",
  "/psychologists/available",
  "/tickets/queue",
  "/tickets/assigned",
  "/tickets/assignments/history",
  "/tickets/mine",
] as const;

describe("Northern Lights / чтение и проверка прав ролей", () => {
  test.skipIf(!adminToken).each(adminReads)(
    "ADMIN GET %s → 200",
    async (path) => {
      const result = await api(path, {
        token: adminToken,
        query: { page: 1, limit: 5 },
      });
      expectPage(result);
    },
  );

  test.skipIf(!adminToken)("ADMIN GET /users/{id} → 404 для неизвестного UUID", async () => {
    const result = await api(`/users/${unknownId}`, { token: adminToken });
    expectError(result, 404, "USER_NOT_FOUND");
  });

  test.skipIf(!adminToken)("ADMIN не читает чужой тикет через GET /tickets/:id", async () => {
    const list = expectPage<{ id: string }>(await api("/tickets/admin", {
      token: adminToken,
      query: { limit: 100 },
    }));
    const ticketId = list.items.find((item) => typeof item.id === "string")?.id;
    if (!ticketId) return;

    const metadata = expectOk(await api<Record<string, unknown>>(
      `/tickets/admin/${ticketId}`,
      { token: adminToken },
    ));
    expect(metadata).not.toHaveProperty("description");
    expect(metadata).not.toHaveProperty("subject");

    // Здесь тестируем запрет на чтение подробностей ЧУЖОГО обращения.
    // Собственные обращения администратор, как и все пользователи, может читать.
    const full = await api(`/tickets/${ticketId}`, { token: adminToken });
    if (full.status === 200) {
      const mine = expectPage<{ id: string }>(await api("/tickets/mine", {
        token: adminToken,
        query: { limit: 100 },
      }));
      expect(mine.items.some((ticket) => ticket.id === ticketId)).toBe(true);
    } else {
      expectError(full, 404);
    }
  });

  test.skipIf(!studentToken).each(studentReads)(
    "STUDENT GET %s → 200",
    async (path) => {
      const result = await api(path, {
        token: studentToken,
        query: path === "/students/me" ? undefined : { page: 1, limit: 5 },
      });
      if (path === "/students/me") {
        expectOk(result);
      } else {
        expectPage(result);
      }
    },
  );

  test.skipIf(!studentToken)("STUDENT GET /users → 403", async () => {
    expectError(await api("/users", { token: studentToken }), 403);
  });

  test.skipIf(!studentToken)("STUDENT GET /tickets/admin → 403", async () => {
    expectError(await api("/tickets/admin", { token: studentToken }), 403);
  });

  test.skipIf(!studentToken)("STUDENT GET /tickets/queue → 403", async () => {
    expectError(await api("/tickets/queue", { token: studentToken }), 403);
  });

  test.skipIf(!psychologistToken).each(psychologistReads)(
    "PSYCHOLOGIST GET %s → 200",
    async (path) => {
      const result = await api(path, {
        token: psychologistToken,
        query: path === "/psychologists/me" || path === "/psychologists/me/workload"
          ? undefined
          : { page: 1, limit: 5 },
      });
      if (path === "/psychologists/me" || path === "/psychologists/me/workload") {
        expectOk(result);
      } else {
        expectPage(result);
      }
    },
  );

  test.skipIf(!psychologistToken)("PSYCHOLOGIST GET /students → 403", async () => {
    expectError(await api("/students", { token: psychologistToken }), 403);
  });

  test.skipIf(!psychologistToken)("PSYCHOLOGIST GET /tickets/admin → 403", async () => {
    expectError(await api("/tickets/admin", { token: psychologistToken }), 403);
  });

  test.skipIf(!adminToken)("ADMIN неверная пагинация → 400", async () => {
    const result = await api("/users", {
      token: adminToken,
      query: { page: 0, limit: 1000 },
    });
    expectError(result, 400, "VALIDATION_ERROR");
  });

  test.skipIf(!adminToken)("ADMIN создание с невалидной схемой → 400, без записи", async () => {
    const result = await api("/specialties", {
      token: adminToken,
      method: "POST",
      body: { code: "!", name: "X" },
    });
    expectError(result, 400, "VALIDATION_ERROR");
  });
});
