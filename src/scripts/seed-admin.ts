import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { prisma } from "../prisma/Client.js";
import { createUserSchema } from "../modules/users/schemas/users.schema.js";

// MARK: Initial administrator (run only from a trusted terminal)
async function main() {
  const input = createUserSchema.parse({ username: process.env.SEED_ADMIN_USERNAME ?? "admin", firstName: process.env.SEED_ADMIN_FIRST_NAME, lastName: process.env.SEED_ADMIN_LAST_NAME, middleName: process.env.SEED_ADMIN_MIDDLE_NAME || null });
  if (await prisma.user.count({ where: { role: "ADMIN" } })) {
    console.log("ADMIN уже существует. Изменений нет.");
    return;
  }
  const initialPassword = randomBytes(32).toString("base64url");
  const passwordHash = await argon2.hash(initialPassword, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 });
  const user = await prisma.$transaction(async (tx) => {
    if (await tx.user.count({ where: { role: "ADMIN" } })) return null;
    const admin = await tx.user.create({ data: { username: input.username, firstName: input.firstName, lastName: input.lastName, middleName: input.middleName ?? null, role: "ADMIN", status: "ACTIVE", passwordHash }, select: { id: true, username: true } });
    await tx.auditLog.create({ data: { actorUserId: null, action: "users.seed_admin", targetType: "User", targetId: admin.id, outcome: "SUCCESS" } });
    return admin;
  }, { isolationLevel: "Serializable" });
  if (!user) { console.log("ADMIN уже существует. Изменений нет."); return; }
  console.log(`ADMIN создан: ${user.username}\nUUID: ${user.id}\nНачальный пароль (сохраните безопасно): ${initialPassword}\nНастройте MFA, затем смените пароль через Auth и сохраните личные коды восстановления.`);
}
main().catch((error: unknown) => {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "SEED_FAILED";
  console.error(`Не удалось создать администратора: ${code}. Проверьте переменные SEED_ADMIN_FIRST_NAME, SEED_ADMIN_LAST_NAME, username и БД.`);
  process.exitCode = 1;
}).finally(async () => { await prisma.$disconnect(); });
