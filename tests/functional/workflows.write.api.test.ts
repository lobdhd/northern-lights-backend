import { randomUUID } from "node:crypto";
import * as OTPAuth from "otpauth";
import { describe, expect, test } from "vitest";
import {
  adminToken,
  api,
  assertIsolatedWriteTarget,
  baseUrl,
  expectError,
  expectOk,
  expectPage,
  nonce,
  writesEnabled,
} from "./api-test.utils.js";

interface Identified {
  id: string;
}

interface TestUser extends Identified {
  username: string;
  role: string;
}

interface LoginData {
  accessToken: string;
  user: TestUser;
}

test.skipIf(!writesEnabled)(
  "Конфигурация режима записи: отдельный backend и JWT тестового ADMIN",
  () => {
    assertIsolatedWriteTarget();
    expect(
      adminToken,
      "Не задан NL_TEST_ADMIN_TOKEN. Получите JWT администратора тестовой БД.",
    ).not.toBe("");
  },
);

/**
 * Положительный end-to-end сценарий для ВСЕХ восьми модулей.
 * Включается вручную только для отдельной тестовой БД на 4011.
 * Учётные данные создаются в ходе теста и не выводятся в журнал.
 * Тестовые записи остаются в ИЗОЛИРОВАННОЙ базе для анализа.
 */
describe.skipIf(!writesEnabled || !adminToken)(
  "Northern Lights / CRUD и бизнес-сценарии (ТОЛЬКО тестовая БД)",
  () => {
    const suffix = nonce();
    const code = `COURSE_${suffix}`.toUpperCase();
    const studentUsername = `course_student_${suffix}`;
    const psychologistUsername = `course_psy_${suffix}`;
    const studentPassword = `Student-${nonce()}-StrongPass!`;

    let specialtyId = "";
    let firstGroupId = "";
    let secondGroupId = "";
    let categoryId = "";
    let studentId = "";
    let studentJwt = "";
    let psychologistId = "";
    let psychologistPassword = "";
    let psychologistJwt = "";
    let ticketId = "";
    let releasedTicketId = "";

    function ensureReady(): void {
      assertIsolatedWriteTarget();
      expect(baseUrl).toContain(":4011");
    }

    test("Specialties: POST → GET → PATCH → архивировать → восстановить → список", async () => {
      ensureReady();

      const created = expectOk<Identified>(await api("/specialties", {
        method: "POST",
        token: adminToken,
        body: {
          code,
          name: `Тестовая специальность ${suffix}`,
          description: "Создано функциональным тестом",
        },
      }), 201);
      specialtyId = created.id;
      expect(specialtyId).toEqual(expect.any(String));

      expectOk(await api(`/specialties/${specialtyId}`, { token: adminToken }));
      const updated = expectOk<{ name: string }>(await api(
        `/specialties/${specialtyId}`,
        {
          method: "PATCH",
          token: adminToken,
          body: { name: `Изменённая специальность ${suffix}` },
        },
      ));
      expect(updated.name).toContain("Изменённая");

      const archived = expectOk<{ isActive: boolean }>(await api(
        `/specialties/${specialtyId}/status`,
        { method: "PATCH", token: adminToken, body: { isActive: false } },
      ));
      expect(archived.isActive).toBe(false);

      const restored = expectOk<{ isActive: boolean }>(await api(
        `/specialties/${specialtyId}/status`,
        { method: "PATCH", token: adminToken, body: { isActive: true } },
      ));
      expect(restored.isActive).toBe(true);

      const page = expectPage<Identified>(await api("/specialties", {
        token: adminToken,
        query: { search: code, page: 1, limit: 20 },
      }));
      expect(page.items.some((item) => item.id === specialtyId)).toBe(true);
    });

    test("Groups: POST двух групп → GET → PATCH → статус → список", async () => {
      ensureReady();
      const first = expectOk<Identified>(await api("/groups", {
        method: "POST",
        token: adminToken,
        body: {
          specialtyId,
          code: `${code}_A`,
          admissionYear: 2025,
          graduationYear: 2029,
        },
      }), 201);
      firstGroupId = first.id;

      const second = expectOk<Identified>(await api("/groups", {
        method: "POST",
        token: adminToken,
        body: { specialtyId, code: `${code}_B` },
      }), 201);
      secondGroupId = second.id;

      expectOk(await api(`/groups/${firstGroupId}`, { token: adminToken }));
      const edited = expectOk<{ graduationYear: number }>(await api(
        `/groups/${firstGroupId}`,
        { method: "PATCH", token: adminToken, body: { graduationYear: 2030 } },
      ));
      expect(edited.graduationYear).toBe(2030);

      expect(
        expectOk<{ isActive: boolean }>(await api(`/groups/${secondGroupId}/status`, {
          method: "PATCH",
          token: adminToken,
          body: { isActive: false },
        })).isActive,
      ).toBe(false);
      expect(
        expectOk<{ isActive: boolean }>(await api(`/groups/${secondGroupId}/status`, {
          method: "PATCH",
          token: adminToken,
          body: { isActive: true },
        })).isActive,
      ).toBe(true);

      const list = expectPage<Identified>(await api("/groups", {
        token: adminToken,
        query: { specialtyId, limit: 50 },
      }));
      expect(list.items.some((group) => group.id === firstGroupId)).toBe(true);
    });

    test("Categories: POST → GET → PATCH → выключить/включить → available", async () => {
      ensureReady();
      const created = expectOk<Identified>(await api("/categories", {
        method: "POST",
        token: adminToken,
        body: {
          code,
          name: `Тестовая категория ${suffix}`,
          description: "Для курсовой работы",
          defaultPriority: "NORMAL",
          sortOrder: 30000,
        },
      }), 201);
      categoryId = created.id;

      expectOk(await api(`/categories/${categoryId}`, { token: adminToken }));
      const updated = expectOk<{ defaultPriority: string }>(await api(
        `/categories/${categoryId}`,
        {
          method: "PATCH",
          token: adminToken,
          body: { defaultPriority: "HIGH", sortOrder: 30001 },
        },
      ));
      expect(updated.defaultPriority).toBe("HIGH");

      const hidden = expectOk<{ isActive: boolean }>(await api(
        `/categories/${categoryId}/status`,
        { method: "PATCH", token: adminToken, body: { isActive: false } },
      ));
      expect(hidden.isActive).toBe(false);

      const visible = expectOk<{ isActive: boolean }>(await api(
        `/categories/${categoryId}/status`,
        { method: "PATCH", token: adminToken, body: { isActive: true } },
      ));
      expect(visible.isActive).toBe(true);

      const available = expectOk<unknown>(await api("/categories/available"));
      expect(available).toBeDefined();
      const list = expectPage<Identified>(await api("/categories", {
        token: adminToken,
        query: { search: code, limit: 50 },
      }));
      expect(list.items.some((category) => category.id === categoryId)).toBe(true);
    });

    test("Users: создание психолога, GET, PATCH, список", async () => {
      ensureReady();
      const created = expectOk<{
        user: TestUser;
        initialPassword: string;
      }>(await api("/users", {
        method: "POST",
        token: adminToken,
        body: {
          username: psychologistUsername,
          firstName: "Тестовый",
          lastName: "Психолог",
        },
      }), 201);
      psychologistId = created.user.id;
      psychologistPassword = created.initialPassword;
      expect(created.user.role).toBe("PSYCHOLOGIST");
      expect(psychologistPassword.length).toBeGreaterThanOrEqual(12);

      const profile = expectOk<TestUser>(await api(`/users/${psychologistId}`, {
        token: adminToken,
      }));
      expect(profile.id).toBe(psychologistId);

      const edited = expectOk<{ firstName: string }>(await api(
        `/users/${psychologistId}`,
        {
          method: "PATCH",
          token: adminToken,
          body: { firstName: "ТестовыйИзменённый" },
        },
      ));
      expect(edited.firstName).toBe("ТестовыйИзменённый");

      const list = expectPage<TestUser>(await api("/users", {
        token: adminToken,
        query: { search: psychologistUsername, limit: 50 },
      }));
      expect(list.items.some((user) => user.id === psychologistId)).toBe(true);
    });

    test("Auth + Students: регистрация → вход → перевод → верификация → профиль", async () => {
      ensureReady();
      const options = expectOk<{
        policyVersion: string;
        groups: Array<{ id: string }>;
      }>(await api("/auth/registration-options"));
      expect(options.groups.some((group) => group.id === firstGroupId)).toBe(true);

      const created = expectOk<{ user: TestUser; recoveryCode: string }>(
        await api("/auth/register", {
          method: "POST",
          body: {
            username: studentUsername,
            password: studentPassword,
            firstName: "Тестовый",
            lastName: "Студент",
            groupId: firstGroupId,
            policyVersion: options.policyVersion,
            acceptPersonalData: true,
            acceptPrivacyPolicy: true,
            acceptTerms: true,
          },
        }),
        201,
      );
      studentId = created.user.id;
      expect(created.user.role).toBe("STUDENT");
      expect(created.recoveryCode).toMatch(/^[a-zA-Z0-9_-]{43}$/);

      const loggedIn = expectOk<LoginData>(await api("/auth/login", {
        method: "POST",
        body: { username: studentUsername, password: studentPassword },
      }));
      studentJwt = loggedIn.accessToken;
      expect(studentJwt).toBeTruthy();

      expectOk(await api("/students/me", { token: studentJwt }));
      expectOk(await api(`/students/${studentId}`, { token: adminToken }));

      const verified = expectOk<{ membershipVerifiedAt: string | null }>(
        await api(`/students/${studentId}/verification`, {
          method: "PATCH",
          token: adminToken,
          body: { verified: true },
        }),
      );
      expect(verified.membershipVerifiedAt).not.toBeNull();

      const transferred = expectOk<{ groupId: string; membershipVerifiedAt: string | null }>(
        await api(`/students/${studentId}/group`, {
          method: "PATCH",
          token: adminToken,
          body: { groupId: secondGroupId },
        }),
      );
      expect(transferred.groupId).toBe(secondGroupId);
      expect(transferred.membershipVerifiedAt).toBeNull();

      expectOk(await api(`/students/${studentId}/verification`, {
        method: "PATCH",
        token: adminToken,
        body: { verified: true },
      }));
      const list = expectPage<unknown>(await api("/students", {
        token: adminToken,
        query: { groupId: secondGroupId, page: 1, limit: 20 },
      }));
      expect(list.items.length).toBeGreaterThan(0);
    });

    test("Psychologists + MFA: настройка, вход, профиль, доступность, нагрузка", async () => {
      ensureReady();
      const setup = expectOk<{ secret: string; uri: string }>(await api(
        "/auth/mfa/setup",
        {
          method: "POST",
          body: { username: psychologistUsername, password: psychologistPassword },
        },
      ));
      expect(setup.secret).toEqual(expect.any(String));

      const totp = OTPAuth.URI.parse(setup.uri) as OTPAuth.TOTP;
      const otp = totp.generate();
      const confirmation = expectOk<{ recoveryCodes: string[] }>(await api(
        "/auth/mfa/confirm",
        {
          method: "POST",
          body: {
            username: psychologistUsername,
            password: psychologistPassword,
            otp,
          },
        },
      ));
      expect(confirmation.recoveryCodes).toHaveLength(8);

      // Сразу после confirm нельзя повторно использовать тот же TOTP.
      // Для тестового аккаунта используем одноразовый резервный код MFA.
      const loggedIn = expectOk<LoginData>(await api("/auth/login", {
        method: "POST",
        body: {
          username: psychologistUsername,
          password: psychologistPassword,
          recoveryCode: confirmation.recoveryCodes[0],
        },
      }));
      psychologistJwt = loggedIn.accessToken;
      expect(psychologistJwt).toBeTruthy();

      const profile = expectOk<{ userId: string }>(await api("/psychologists/me", {
        token: psychologistJwt,
      }));
      expect(profile.userId).toBe(psychologistId);
      expectOk(await api(`/psychologists/${psychologistId}`, { token: adminToken }));

      expectOk(await api(`/psychologists/${psychologistId}`, {
        method: "PATCH",
        token: adminToken,
        body: { jobTitle: "Тестовый психолог", office: "Тест" },
      }));
      expectOk(await api(`/psychologists/${psychologistId}/availability`, {
        method: "PATCH",
        token: adminToken,
        body: { isAcceptingTickets: true },
      }));
      expectOk(await api("/psychologists/me", {
        method: "PATCH",
        token: psychologistJwt,
        body: { bio: "Автоматический тестовый аккаунт" },
      }));
      const availability = expectOk<{ isAcceptingAppointments: boolean }>(
        await api("/psychologists/me/availability", {
          method: "PATCH",
          token: psychologistJwt,
          body: { isAcceptingAppointments: true },
        }),
      );
      expect(availability.isAcceptingAppointments).toBe(true);

      expectOk(await api("/psychologists/me/workload", { token: psychologistJwt }));
      expectPage(await api("/psychologists/available", { token: studentJwt }));
      expectPage(await api("/psychologists", { token: adminToken }));
    });

    test("Tickets: создание, очереди, история, доступ админа, приоритет, claim", async () => {
      ensureReady();
      const created = expectOk<Identified>(await api("/tickets", {
        method: "POST",
        token: studentJwt,
        body: {
          categoryId,
          type: "SUPPORT_REQUEST",
          subject: `Тестовое обращение ${suffix}`,
          description: "Данные только для тестовой БД",
        },
      }), 201);
      ticketId = created.id;
      expect(ticketId).toBeTruthy();

      expectOk(await api(`/tickets/${ticketId}`, { token: studentJwt }));
      expectPage(await api("/tickets/mine", { token: studentJwt }));
      expectPage(await api("/tickets/queue", { token: psychologistJwt }));
      expectPage(await api("/tickets/admin", { token: adminToken }));

      const adminView = expectOk<Record<string, unknown>>(await api(
        `/tickets/admin/${ticketId}`,
        { token: adminToken },
      ));
      expect(adminView).not.toHaveProperty("subject");
      expect(adminView).not.toHaveProperty("description");
      expectError(await api(`/tickets/${ticketId}`, { token: adminToken }), 404);

      const priority = expectOk<{ priority: string }>(await api(
        `/tickets/${ticketId}/priority`,
        {
          method: "PATCH",
          token: adminToken,
          body: { priority: "CRITICAL" },
        },
      ));
      expect(priority.priority).toBe("CRITICAL");
      expectPage(await api(`/tickets/${ticketId}/history`, {
        token: studentJwt,
      }));

      const claimed = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/claim`,
        { method: "POST", token: psychologistJwt, body: {} },
      ));
      expect(claimed.status).toBe("IN_PROGRESS");
      expectPage(await api("/tickets/assigned", { token: psychologistJwt }));
      expectOk(await api(`/tickets/${ticketId}`, { token: psychologistJwt }));
      expectError(await api(`/tickets/${ticketId}/notes`, { token: studentJwt }), 404);
    });

    test("Messages + Notes: отправка, дубликат, чтение, приватность", async () => {
      ensureReady();
      const list = expectOk<{ items: unknown[] }>(await api(
        `/tickets/${ticketId}/messages`,
        { token: studentJwt },
      ));
      expect(Array.isArray(list.items)).toBe(true);

      const clientMessageId = randomUUID();
      const sent = expectOk<{ message: Identified; duplicate: boolean }>(
        await api(`/tickets/${ticketId}/messages`, {
          method: "POST",
          token: studentJwt,
          body: { clientMessageId, body: `Тестовое сообщение ${suffix}` },
        }),
        201,
      );
      expect(sent.duplicate).toBe(false);

      const duplicate = expectOk<{ message: Identified; duplicate: boolean }>(
        await api(`/tickets/${ticketId}/messages`, {
          method: "POST",
          token: studentJwt,
          body: { clientMessageId, body: `Тестовое сообщение ${suffix}` },
        }),
      );
      expect(duplicate.duplicate).toBe(true);
      expect(duplicate.message.id).toBe(sent.message.id);

      const visibleToPsychologist = expectOk<{ items: Identified[] }>(
        await api(`/tickets/${ticketId}/messages`, { token: psychologistJwt }),
      );
      expect(visibleToPsychologist.items.some((item) => item.id === sent.message.id))
        .toBe(true);

      const read = expectOk<{ marked: number }>(await api(
        `/tickets/${ticketId}/messages/read`,
        {
          method: "POST",
          token: psychologistJwt,
          body: { messageIds: [sent.message.id] },
        },
      ));
      expect(read.marked).toBeGreaterThanOrEqual(0);

      const reply = expectOk<{ message: Identified }>(await api(
        `/tickets/${ticketId}/messages`,
        {
          method: "POST",
          token: psychologistJwt,
          body: { clientMessageId: randomUUID(), body: "Ответ психолога" },
        },
      ), 201);
      expectOk(await api(`/tickets/${ticketId}/messages/read`, {
        method: "POST",
        token: studentJwt,
        body: { messageIds: [reply.message.id] },
      }));

      const note = expectOk<Identified>(await api(`/tickets/${ticketId}/notes`, {
        method: "POST",
        token: psychologistJwt,
        body: { body: "Приватная заметка тестового психолога" },
      }), 201);
      expect(note.id).toBeTruthy();
      expectPage(await api(`/tickets/${ticketId}/notes`, { token: psychologistJwt }));
      expectError(await api(`/tickets/${ticketId}/messages`, { token: adminToken }), 404);
    });

    test("Tickets: статусы → решение → закрытие → повторное открытие → release", async () => {
      ensureReady();
      const waiting = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/status`,
        {
          method: "PATCH",
          token: psychologistJwt,
          body: { status: "WAITING_FOR_USER" },
        },
      ));
      expect(waiting.status).toBe("WAITING_FOR_USER");

      const resumed = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/status`,
        {
          method: "PATCH",
          token: psychologistJwt,
          body: { status: "IN_PROGRESS" },
        },
      ));
      expect(resumed.status).toBe("IN_PROGRESS");

      const resolved = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/resolve`,
        { method: "POST", token: psychologistJwt, body: {} },
      ));
      expect(resolved.status).toBe("RESOLVED");
      expectError(await api(`/tickets/${ticketId}/notes`, { token: psychologistJwt }), 404);

      const closed = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/close`,
        { method: "POST", token: studentJwt, body: {} },
      ));
      expect(closed.status).toBe("CLOSED");

      const reopened = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/reopen`,
        { method: "POST", token: studentJwt, body: {} },
      ));
      expect(reopened.status).toBe("REOPENED");

      expectOk(await api(`/tickets/${ticketId}/claim`, {
        method: "POST",
        token: psychologistJwt,
        body: {},
      }));
      const released = expectOk<{ status: string }>(await api(
        `/tickets/${ticketId}/release`,
        { method: "POST", token: psychologistJwt, body: {} },
      ));
      expect(released.status).toBe("NEW");
      expectPage(await api("/tickets/assignments/history", {
        token: psychologistJwt,
      }));
      expectPage(await api(`/tickets/${ticketId}/history`, {
        token: studentJwt,
      }));

      // Дополнительная заявка для проверки пустой очереди/прочих переходов.
      const second = expectOk<Identified>(await api("/tickets", {
        method: "POST",
        token: studentJwt,
        body: {
          categoryId,
          subject: `Второе тестовое обращение ${suffix}`,
          description: "Проверка повторного создания обращения",
        },
      }), 201);
      releasedTicketId = second.id;
      expect(releasedTicketId).toBeTruthy();
    });

    test("Users: выдача resetToken, отзыв сессий, блокировка/разблокировка", async () => {
      ensureReady();
      const reset = expectOk<{
        username: string;
        resetToken: string;
        expiresAt: string;
      }>(await api(`/users/${psychologistId}/password-reset`, {
        method: "POST",
        token: adminToken,
        body: { identityVerified: true },
      }), 201);
      expect(reset.username).toBe(psychologistUsername);
      expect(reset.resetToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);

      const sessions = expectOk<{ revokedCount: number }>(await api(
        `/users/${psychologistId}/revoke-sessions`,
        { method: "POST", token: adminToken, body: {} },
      ));
      expect(sessions.revokedCount).toBeGreaterThanOrEqual(1);

      const blocked = expectOk<{ status: string }>(await api(
        `/users/${psychologistId}/status`,
        { method: "PATCH", token: adminToken, body: { status: "BLOCKED" } },
      ));
      expect(blocked.status).toBe("BLOCKED");

      const active = expectOk<{ status: string }>(await api(
        `/users/${psychologistId}/status`,
        { method: "PATCH", token: adminToken, body: { status: "ACTIVE" } },
      ));
      expect(active.status).toBe("ACTIVE");

      expectError(await api("/psychologists/me", { token: psychologistJwt }), 401);
    });
  },
);
