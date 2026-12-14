import type { Prisma } from "../../../generated/prisma/client.js";
import { type Actor, type Tx, transaction, fail } from "../../_shared/final-module-access.js";
import type { AdminAnalyticsInput } from "../schemas/analytics.schema.js";

const privacyThreshold = 5;
type CountRow = { key: string; count: number };
function distribution(rows: CountRow[]): CountRow[] | null {
  return rows.some(row => row.count > 0 && row.count < privacyThreshold) ? null : rows;
}
function privateCount(value: number): number | null { return value < privacyThreshold ? null : value; }
function total(rows: CountRow[]): number { return rows.reduce((sum, row) => sum + row.count, 0); }
async function ticketCounts(tx: Tx, where: Prisma.TicketWhereInput): Promise<CountRow[]> {
  const rows = await tx.ticket.groupBy({ by: ["status"], where, _count: { _all: true } });
  return rows.map((row: { status: string; _count: { _all: number } }) => ({ key: row.status, count: row._count._all }));
}
async function appointmentCounts(tx: Tx, where: Prisma.AppointmentWhereInput): Promise<CountRow[]> {
  const rows = await tx.appointment.groupBy({ by: ["status"], where, _count: { _all: true } });
  return rows.map((row: { status: string; _count: { _all: number } }) => ({ key: row.status, count: row._count._all }));
}
export async function getMine(actor: Actor) {
  return transaction(actor, [], async (tx, principal) => {
    const tickets = await ticketCounts(tx, { authorId: principal.userId, isAnonymous: false });
    const appointments = await appointmentCounts(tx, { requesterId: principal.userId });
    return { tickets: { total: total(tickets), byStatus: tickets }, appointments: { total: total(appointments), byStatus: appointments }, asOf: new Date() };
  });
}
export async function getPsychologistAnalytics(actor: Actor) {
  return transaction(actor, ["PSYCHOLOGIST"], async (tx, principal) => {
    const psychologistId = principal.userId;
    if (!await tx.psychologistProfile.findUnique({ where: { userId: psychologistId }, select: { userId: true } })) fail(404, "PROFILE_NOT_FOUND", "Профиль психолога не найден");
    const active = await ticketCounts(tx, { assignedPsychologistId: psychologistId, status: { in: ["IN_PROGRESS", "WAITING_FOR_USER"] }, activeAssignment: { is: { psychologistId, outcome: "ACTIVE" } } });
    const assignmentsRaw = await tx.ticketAssignment.groupBy({ by: ["outcome"], where: { psychologistId }, _count: { _all: true } });
    const assignments = assignmentsRaw.map((row: { outcome: string; _count: { _all: number } }) => ({ key: row.outcome, count: row._count._all }));
    const appointments = await appointmentCounts(tx, { slot: { is: { psychologistId } } });
    const now = new Date();
    const upcoming = await tx.appointment.count({ where: { slot: { is: { psychologistId, endsAt: { gt: now } } }, activeSlotId: { not: null }, status: { in: ["PENDING", "CONFIRMED"] } } });
    return { activeTickets: { total: total(active), byStatus: active }, assignments: { total: total(assignments), byOutcome: assignments }, consultations: { total: total(appointments), byStatus: appointments, upcoming }, asOf: now };
  });
}
function monthWindow(value?: string) {
  const now = new Date();
  const current = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const from = value ? new Date(`${value}-01T00:00:00.000Z`) : previous;
  if (!Number.isFinite(from.getTime()) || from >= current) fail(400, "INVALID_MONTH", "Выберите завершённый календарный месяц UTC");
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  return { from, to, month: from.toISOString().slice(0, 7) };
}
type DurationRow = { responseCount: bigint | number; resolvedCount: bigint | number; avgResponseSeconds: unknown; avgResolveSeconds: unknown };
function roundedHours(count: bigint | number, value: unknown, cohortSize: number): number | null {
  const n = Number(count);
  if (n < privacyThreshold || (cohortSize - n > 0 && cohortSize - n < privacyThreshold) || value === null || value === undefined) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds / 3600) : null;
}
export async function getAdminAnalytics(actor: Actor, input: AdminAnalyticsInput) {
  const period = monthWindow(input.month);
  return transaction(actor, ["ADMIN"], async (tx) => {
    const createdAt = { gte: period.from, lt: period.to };
    const where: Prisma.TicketWhereInput = { createdAt };
    const ticketTotal = await tx.ticket.count({ where });
    const consultationTotal = await tx.appointment.count({ where: { createdAt } });
    const statuses = ticketTotal >= privacyThreshold ? distribution(await ticketCounts(tx, where)) : null;
    const consultationStatuses = consultationTotal >= privacyThreshold ? distribution(await appointmentCounts(tx, { createdAt })) : null;
    let categories: { key: string; name: string; count: number }[] | null = null;
    let anonymity: CountRow[] | null = null;
    let averageFirstResponseHours: number | null = null;
    let averageResolutionHours: number | null = null;
    if (ticketTotal >= privacyThreshold) {
      const rows = await tx.ticket.groupBy({ by: ["categoryId"], where, _count: { _all: true } });
      const counts = rows.map((row: { categoryId: string; _count: { _all: number } }) => ({ key: row.categoryId, count: row._count._all }));
      if (distribution(counts)) {
        const labels = await tx.ticketCategory.findMany({ where: { id: { in: counts.map(row => row.key) } }, select: { id: true, name: true } });
        const names = new Map<string, string>(labels.map((row: { id: string; name: string }): [string, string] => [row.id, row.name]));
        categories = counts.map(row => ({ ...row, name: names.get(row.key) ?? "Категория" })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
      }
      const anonymous = await tx.ticket.count({ where: { ...where, isAnonymous: true } });
      anonymity = distribution([{ key: "ANONYMOUS", count: anonymous }, { key: "REGISTERED", count: ticketTotal - anonymous }]);
      const timing = await tx.$queryRaw<DurationRow[]>`SELECT COUNT(CASE WHEN firstResponseAt >= createdAt THEN 1 END) AS responseCount, COUNT(CASE WHEN resolvedAt >= createdAt THEN 1 END) AS resolvedCount, AVG(CASE WHEN firstResponseAt >= createdAt THEN TIMESTAMPDIFF(SECOND, createdAt, firstResponseAt) END) AS avgResponseSeconds, AVG(CASE WHEN resolvedAt >= createdAt THEN TIMESTAMPDIFF(SECOND, createdAt, resolvedAt) END) AS avgResolveSeconds FROM Ticket WHERE createdAt >= ${period.from} AND createdAt < ${period.to}`;
      const row = timing[0];
      if (row) {
        averageFirstResponseHours = roundedHours(row.responseCount, row.avgResponseSeconds, ticketTotal);
        averageResolutionHours = roundedHours(row.resolvedCount, row.avgResolveSeconds, ticketTotal);
      }
    }
    const anonymousCount = anonymity?.find(row => row.key === "ANONYMOUS")?.count;
    return { period, privacyThreshold, tickets: { total: privateCount(ticketTotal), byStatus: statuses, byCategory: categories, byAnonymity: anonymity, anonymousSharePercent: anonymousCount === undefined ? null : Math.round(anonymousCount / ticketTotal * 100), averageFirstResponseHours, averageResolutionHours }, consultations: { total: privateCount(consultationTotal), byStatus: consultationStatuses }, asOf: new Date() };
  });
}
