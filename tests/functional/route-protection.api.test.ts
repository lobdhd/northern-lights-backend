import { describe, expect, test } from "vitest";
import { api, expectError, unknownId } from "./api-test.utils.js";

interface ProtectedRoute {
  method: "GET" | "POST" | "PATCH";
  path: string;
  module: string;
}

/**
 * Каждая запись соответствует реальному маршруту из присланных routers.
 * Тест отправляет запрос БЕЗ Authorization, поэтому не меняет данные.
 */
const routes: ProtectedRoute[] = [
  // Users: 7 маршрутов
  { module: "Users", method: "GET", path: "/users" },
  { module: "Users", method: "GET", path: `/users/${unknownId}` },
  { module: "Users", method: "POST", path: "/users" },
  { module: "Users", method: "PATCH", path: `/users/${unknownId}/status` },
  { module: "Users", method: "POST", path: `/users/${unknownId}/revoke-sessions` },
  { module: "Users", method: "POST", path: `/users/${unknownId}/password-reset` },
  { module: "Users", method: "PATCH", path: `/users/${unknownId}` },

  // Students: 5 маршрутов
  { module: "Students", method: "GET", path: "/students/me" },
  { module: "Students", method: "GET", path: "/students" },
  { module: "Students", method: "GET", path: `/students/${unknownId}` },
  { module: "Students", method: "PATCH", path: `/students/${unknownId}/group` },
  { module: "Students", method: "PATCH", path: `/students/${unknownId}/verification` },

  // Specialties: 5 маршрутов
  { module: "Specialties", method: "GET", path: "/specialties" },
  { module: "Specialties", method: "GET", path: `/specialties/${unknownId}` },
  { module: "Specialties", method: "POST", path: "/specialties" },
  { module: "Specialties", method: "PATCH", path: `/specialties/${unknownId}/status` },
  { module: "Specialties", method: "PATCH", path: `/specialties/${unknownId}` },

  // Psychologists: 9 маршрутов
  { module: "Psychologists", method: "GET", path: "/psychologists/available" },
  { module: "Psychologists", method: "GET", path: "/psychologists/me" },
  { module: "Psychologists", method: "GET", path: "/psychologists/me/workload" },
  { module: "Psychologists", method: "PATCH", path: "/psychologists/me" },
  { module: "Psychologists", method: "PATCH", path: "/psychologists/me/availability" },
  { module: "Psychologists", method: "GET", path: "/psychologists" },
  { module: "Psychologists", method: "GET", path: `/psychologists/${unknownId}` },
  { module: "Psychologists", method: "PATCH", path: `/psychologists/${unknownId}` },
  { module: "Psychologists", method: "PATCH", path: `/psychologists/${unknownId}/availability` },

  // Groups: 5 маршрутов
  { module: "Groups", method: "GET", path: "/groups" },
  { module: "Groups", method: "GET", path: `/groups/${unknownId}` },
  { module: "Groups", method: "POST", path: "/groups" },
  { module: "Groups", method: "PATCH", path: `/groups/${unknownId}/status` },
  { module: "Groups", method: "PATCH", path: `/groups/${unknownId}` },

  // Messages: 3 маршрута, общий префикс /tickets
  { module: "Messages", method: "GET", path: `/tickets/${unknownId}/messages` },
  { module: "Messages", method: "POST", path: `/tickets/${unknownId}/messages` },
  { module: "Messages", method: "POST", path: `/tickets/${unknownId}/messages/read` },

  // Categories: 5 защищённых маршрутов (+ available публичный)
  { module: "Categories", method: "GET", path: "/categories" },
  { module: "Categories", method: "GET", path: `/categories/${unknownId}` },
  { module: "Categories", method: "POST", path: "/categories" },
  { module: "Categories", method: "PATCH", path: `/categories/${unknownId}/status` },
  { module: "Categories", method: "PATCH", path: `/categories/${unknownId}` },

  // Tickets: 18 маршрутов
  { module: "Tickets", method: "POST", path: "/tickets" },
  { module: "Tickets", method: "GET", path: "/tickets/mine" },
  { module: "Tickets", method: "GET", path: "/tickets/queue" },
  { module: "Tickets", method: "GET", path: "/tickets/assigned" },
  { module: "Tickets", method: "GET", path: "/tickets/assignments/history" },
  { module: "Tickets", method: "GET", path: "/tickets/admin" },
  { module: "Tickets", method: "GET", path: `/tickets/admin/${unknownId}` },
  { module: "Tickets", method: "GET", path: `/tickets/${unknownId}/history` },
  { module: "Tickets", method: "GET", path: `/tickets/${unknownId}/notes` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/notes` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/claim` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/release` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/resolve` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/close` },
  { module: "Tickets", method: "POST", path: `/tickets/${unknownId}/reopen` },
  { module: "Tickets", method: "PATCH", path: `/tickets/${unknownId}/status` },
  { module: "Tickets", method: "PATCH", path: `/tickets/${unknownId}/priority` },
  { module: "Tickets", method: "GET", path: `/tickets/${unknownId}` },
];

describe("Northern Lights / авторизация всех защищённых маршрутов", () => {
  test.each(routes)("$module $method $path → 401 без токена", async (route) => {
    const result = await api(route.path, {
      method: route.method,
      body: route.method === "GET" ? undefined : {},
    });

    expectError(result, 401);
  });

  test("GET /categories/available → 200 без токена", async () => {
    const result = await api<{ items?: unknown[] }>("/categories/available");

    expect(result.status).toBe(200);
    expect(result.body.success).toBe(true);
  });
});
