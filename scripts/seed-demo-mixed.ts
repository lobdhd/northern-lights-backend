import 'dotenv/config';
import { createHash } from 'node:crypto';
import { prisma } from '../src/prisma/Client.js';
import type { Prisma } from '../src/generated/prisma/client.js';

const targetId = '1899f945-3096-4387-b6ff-c0399243d8d5';
const psychologistId = 'cd93fad7-2e18-4cc2-8efe-459b3dc3abd7';
const apply = process.argv.includes('--apply');
const now = new Date();
const day = 86400000;
const id = (key: string) => {
  const h = createHash('sha256').update(`northern-lights-demo-v1:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const specialties = [
  ['IT', 'Программное обеспечение'], ['IS', 'Информационные системы'],
  ['DES', 'Дизайн'], ['ACC', 'Учёт и аудит'], ['MGT', 'Менеджмент'],
  ['NET', 'Вычислительная техника и сети'], ['ELE', 'Электроснабжение'],
  ['LOG', 'Логистика'],
];
const topics = [
  ['EXAM', 'Учебная тревожность', 'Волнение перед экзаменами', 'Перед контрольными сложно сосредоточиться.', 'Попробуем составить план подготовки с перерывами.'],
  ['ADAPT', 'Адаптация', 'Привыкание к колледжу', 'Пока сложно привыкнуть к новому коллективу.', 'Обсудим небольшие шаги для знакомства с группой.'],
  ['PEERS', 'Отношения со сверстниками', 'Общение в группе', 'Не получается спокойно обсуждать общие задания.', 'Можно разобрать способы конструктивного общения.'],
  ['REST', 'Эмоциональное состояние', 'Усталость после занятий', 'После учебного дня не хватает сил на задания.', 'Предлагаю обсудить нагрузку и режим отдыха.'],
  ['MOT', 'Учебная мотивация', 'Потеря интереса к учёбе', 'Трудно начать выполнять домашние задания.', 'Попробуем разделить задачи на небольшие этапы.'],
  ['TEACH', 'Общение с преподавателями', 'Вопросы на занятиях', 'Стесняюсь задавать вопросы преподавателю.', 'Обсудим, как сформулировать вопрос заранее.'],
  ['CAREER', 'Профориентация', 'Выбор профессии', 'Хочу понять, какое направление мне подходит.', 'Начнём с интересов и сильных сторон.'],
  ['PUBLIC', 'Уверенность в себе', 'Публичное выступление', 'Волнуюсь перед презентацией проекта.', 'Попробуем подготовить короткую репетицию.'],
  ['TIME', 'Самоорганизация', 'Планирование недели', 'Не успеваю распределять учебные задания.', 'Составим простой список приоритетов.'],
  ['HELP', 'Общие консультации', 'Вопрос о консультации', 'Хочу узнать, как проходит беседа с психологом.', 'Расскажу о формате консультации и конфиденциальности.'],
];
const statuses = [
  ...Array(12).fill('NEW'), ...Array(18).fill('IN_PROGRESS'),
  ...Array(10).fill('WAITING_FOR_USER'), ...Array(20).fill('RESOLVED'),
  ...Array(16).fill('CLOSED'), ...Array(4).fill('REOPENED'),
] as Prisma.TicketCreateManyInput['status'][];

async function run(tx: Prisma.TransactionClient) {
  const psychologist = await tx.user.findUnique({ where: { id: psychologistId } });
  if (!psychologist || psychologist.role !== 'PSYCHOLOGIST' || psychologist.status !== 'ACTIVE') {
    throw new Error('Активный психолог не найден');
  }
  const student = await tx.user.findUnique({ where: { id: '9ed9cdc2-c968-48f2-9203-e76b0f704f91' } });
  if (!student || student.role !== 'STUDENT' || student.id === targetId) {
    throw new Error('Указанный студент не найден');
  }
  const studentId = student.id;
  console.log('Студент:', student.username, student.status);
  if (process.argv.includes('--activate-student')) {
    await tx.user.update({ where: { id: studentId }, data: { status: 'ACTIVE' } });
  }
  const target = await tx.user.findUnique({ where: { id: targetId } });
  if (target && target.role !== 'STUDENT') throw new Error('Удаляемый аккаунт не студент');
  if (target) {
    // Preserve other users' records; remove only the target's own business records.
    const tickets = await tx.ticket.findMany({ where: { authorId: targetId }, select: { id: true } });
    const ids = tickets.map(t => t.id);
    await tx.ticketAssignment.updateMany({ where: { activeTicketId: { in: ids } }, data: { activeTicketId: null } });
    await tx.ticket.deleteMany({ where: { id: { in: ids } } });
    // Abort rather than silently damage unrelated conversations or audit history.
    const blockers = await Promise.all([
      tx.ticketMessage.count({ where: { senderUserId: targetId } }),
      tx.ticketStatusHistory.count({ where: { actorUserId: targetId } }),
      tx.ticketAssignment.count({ where: { endedById: targetId } }),
      tx.appointment.count({ where: { cancelledById: targetId, requesterId: { not: targetId } } }),
      tx.passwordResetToken.count({ where: { issuedById: targetId, userId: { not: targetId } } }),
    ]);
    if (blockers.some(Boolean)) throw new Error(`Есть связи с чужими записями: ${blockers.join(', ')}`);
    await tx.appointment.deleteMany({ where: { requesterId: targetId } });
    await tx.messageReadReceipt.deleteMany({ where: { readerUserId: targetId } });
    await tx.userConsent.deleteMany({ where: { userId: targetId } });
    await tx.auditLog.updateMany({ where: { actorUserId: targetId }, data: { actorUserId: null } });
    await tx.user.delete({ where: { id: targetId } });
  }
  await tx.psychologistProfile.upsert({
    where: { userId: psychologistId }, update: { isAcceptingTickets: true, isAcceptingAppointments: true },
    create: { userId: psychologistId, jobTitle: 'Педагог-психолог', office: 'Кабинет 205' },
  });
  for (const [code, name] of specialties) {
    const specialty = await tx.specialty.upsert({ where: { code }, update: {}, create: { code, name } });
    for (let course = 1; course <= 3; course++) {
      const year = now.getUTCFullYear() - course + 1;
      const groupCode = `${code}-${String(year).slice(-2)}-1`;
      await tx.studentGroup.upsert({ where: { code: groupCode }, update: {}, create: {
        code: groupCode, specialtyId: specialty.id, admissionYear: year, graduationYear: year + 3,
      } });
    }
  }
  const group = await tx.studentGroup.findFirstOrThrow({ where: { isActive: true, specialty: { isActive: true } }, orderBy: { code: 'asc' } });
  await tx.studentProfile.upsert({ where: { userId: studentId }, update: {}, create: { userId: studentId, groupId: group.id } });
  const categories = [];
  for (const [i, [code, name]] of topics.entries()) {
    categories.push(await tx.ticketCategory.upsert({ where: { code }, update: {}, create: { code, name, sortOrder: i } }));
  }
  let created = 0;
  for (let i = 0; i < 110; i++) {
    const anonymous = i < 80;
    const ticketId = id(`ticket:${i}`);
    if (await tx.ticket.findUnique({ where: { id: ticketId } })) continue;
    const topic = topics[i % topics.length];
    const status = statuses[(i * 37) % 80]!;
    const assigned = status !== 'NEW';
    const finished = status === 'RESOLVED' || status === 'CLOSED';
    const start = new Date(now.getTime() - (3 + (i * 17) % 87) * day);
    const at = (hours: number) => new Date(start.getTime() + hours * 3600000);
    const priority = i % 13 === 0 ? 'HIGH' : i % 5 === 0 ? 'LOW' : 'NORMAL';
    const messages = assigned ? [topic[3], topic[4], 'Спасибо, попробую применить рекомендации.', 'Хорошо, при необходимости продолжим обсуждение.'] : [topic[3]];
    await tx.ticket.create({ data: {
      id: ticketId, categoryId: categories[i % topics.length].id,
      subject: topic[2], description: `[ДЕМО] ${topic[3]}`,
      type: i % 3 === 0 ? 'CONSULTATION' : 'SUPPORT_REQUEST',
      status, priority, isAnonymous: anonymous, authorId: anonymous ? null : studentId,
      assignedPsychologistId: assigned && !finished ? psychologistId : null,
      messageSequence: messages.length, firstResponseAt: assigned ? at(2) : null,
      lastMessageAt: at(messages.length), triagedAt: assigned ? at(1) : null,
      resolvedAt: finished ? at(6) : null, closedAt: status === 'CLOSED' ? at(8) : null,
      createdAt: start, updatedAt: at(assigned ? 10 : 1),
    } });
    const access = anonymous ? await tx.anonymousAccess.create({ data: {
      ticketId, secretHash: hash(), policyVersion: process.env.AUTH_POLICY_VERSION || 'demo-v1',
      policyAcceptedAt: start, createdAt: start,
    } }) : null;
    if (assigned) await tx.ticketAssignment.create({ data: {
      ticketId, psychologistId, activeTicketId: finished ? null : ticketId,
      outcome: finished ? 'COMPLETED' : 'ACTIVE', assignedAt: at(1),
      endedAt: finished ? at(6) : null, endedById: finished ? psychologistId : null,
    } });
    const history: Prisma.TicketStatusHistoryCreateManyInput[] = [{
      ticketId, actorType: anonymous ? 'ANONYMOUS' : 'USER', actorUserId: anonymous ? null : studentId, toStatus: 'NEW', toPriority: priority, createdAt: start,
    }];
    if (assigned) history.push({ ticketId, actorType: 'USER', actorUserId: psychologistId, fromStatus: 'NEW', toStatus: 'IN_PROGRESS', createdAt: at(1) });
    if (status === 'CLOSED' || status === 'REOPENED') history.push({ ticketId, actorType: 'USER', actorUserId: psychologistId, fromStatus: 'IN_PROGRESS', toStatus: 'RESOLVED', createdAt: at(6) });
    if (assigned && status !== 'IN_PROGRESS') history.push({
      ticketId, actorType: status === 'REOPENED' && anonymous ? 'ANONYMOUS' : 'USER',
      actorUserId: status === 'REOPENED' ? (anonymous ? null : studentId) : psychologistId,
      fromStatus: status === 'CLOSED' || status === 'REOPENED' ? 'RESOLVED' : 'IN_PROGRESS', toStatus: status, createdAt: at(8),
    });
    await tx.ticketStatusHistory.createMany({ data: history });
    for (const [j, body] of messages.entries()) {
      const staff = j % 2 === 1;
      const message = await tx.ticketMessage.create({ data: {
        ticketId, clientMessageId: id(`message:${i}:${j}`), sequence: j + 1,
        senderType: staff ? 'PSYCHOLOGIST' : 'AUTHOR', senderUserId: staff ? psychologistId : anonymous ? null : studentId,
        body, createdAt: at(j + 1),
      } });
      if (assigned) await tx.messageReadReceipt.create({ data: {
        messageId: message.id, readerUserId: staff ? (anonymous ? null : studentId) : psychologistId, anonymousAccessId: staff ? access?.id : null, readAt: at(j + 2),
      } });
      if (i < 10 && j === 0) {
        const data = Buffer.from('Демонстрационный материал: план вопросов для консультации.');
        await tx.attachment.create({ data: { messageId: message.id, fileName: 'demo-plan.txt', mimeType: 'text/plain', size: data.length, data, scanStatus: 'PENDING', createdAt: at(1) } });
      }
    }
    if (assigned && i % 3 !== 0) await tx.ticketNote.create({ data: {
      ticketId, psychologistId, body: '[ДЕМО] Обсудить запрос и согласовать дальнейшие шаги.', createdAt: at(5),
    } });
    created++;
  }
  let slots = 0;
  for (let offset = 1; offset <= 28 && slots < 60; offset++) {
    const date = new Date(now.getTime() + offset * day);
    if ([0, 6].includes(date.getUTCDay())) continue;
    for (const hour of [5, 7, 9]) {
      const startsAt = new Date(date); startsAt.setUTCHours(hour, 0, 0, 0);
      const endsAt = new Date(startsAt.getTime() + 45 * 60000);
      const slotId = id(`slot:${startsAt.toISOString()}`);
      const overlap = await tx.appointmentSlot.findFirst({ where: { psychologistId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } });
      if (!overlap) await tx.appointmentSlot.create({ data: { id: slotId, psychologistId, startsAt, endsAt, status: slots % 9 === 0 ? 'BLOCKED' : 'AVAILABLE' } });
      slots++;
    }
  }
  let appointments = 0;
  for (let i = 0; i < 12; i++) {
    const appointmentId = id(`appointment:${i}`);
    if (await tx.appointment.findUnique({ where: { id: appointmentId } })) continue;
    const past = i < 10;
    const startsAt = new Date(now.getTime() + (past ? -(i + 2) : i - 9) * day);
    startsAt.setUTCHours(6, 0, 0, 0);
    if ([0, 6].includes(startsAt.getUTCDay())) continue;
    const endsAt = new Date(startsAt.getTime() + 45 * 60000);
    const overlap = await tx.appointmentSlot.findFirst({ where: { psychologistId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } });
    if (overlap) continue;
    const slot = await tx.appointmentSlot.create({ data: { id: id(`booked-slot:${i}`), psychologistId, startsAt, endsAt } });
    const status = past ? (i % 5 === 0 ? 'CANCELLED' : i % 7 === 0 ? 'NO_SHOW' : 'COMPLETED') : (i % 2 === 0 ? 'PENDING' : 'CONFIRMED');
    const active = status === 'PENDING' || status === 'CONFIRMED';
    const createdAt = new Date(Math.min(now.getTime() - 60000, startsAt.getTime() - day));
    await tx.appointment.create({ data: {
      id: appointmentId, requesterId: studentId, slotId: slot.id,
      activeSlotId: active ? slot.id : null, status, createdAt,
      confirmedAt: status === 'PENDING' || status === 'CANCELLED' ? null : createdAt,
      cancelledAt: status === 'CANCELLED' ? createdAt : null,
      cancelledById: status === 'CANCELLED' ? studentId : null,
      completedAt: status === 'COMPLETED' ? endsAt : null,
      updatedAt: past && status !== 'CANCELLED' ? endsAt : createdAt,
    } });
    appointments++;
  }
  console.log({ appointments, deletedUser: Boolean(target), newTickets: created, plannedSlots: slots });
}

async function main() {
  const rollback = new Error('DEMO_DRY_RUN_ROLLBACK');
  try {
    await prisma.$transaction(async tx => {
      await run(tx);
      if (!apply) throw rollback;
    }, { timeout: 120000, isolationLevel: 'Serializable' });
    console.log('Демонстрационные данные сохранены.');
  } catch (error) {
    if (error !== rollback) throw error;
    console.log('Проверка успешна. Все изменения отменены. Для сохранения добавьте --apply.');
  } finally {
    await prisma.$disconnect();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
