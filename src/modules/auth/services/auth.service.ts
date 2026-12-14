import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import * as OTPAuth from "otpauth";
import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { RegisterInput, LoginInput, ResetPasswordInput, ChangePasswordInput, MfaSetupInput, MfaConfirmInput } from "../schemas/auth.schema.js";

// MARK: Configuration
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
const jwtSecret = required("JWT_ACCESS_SECRET");
if (Buffer.byteLength(jwtSecret) < 32) throw new Error("JWT_ACCESS_SECRET must have at least 32 bytes");
const mfaKeyHex = required("MFA_ENCRYPTION_KEY");
if (!/^[a-fA-F0-9]{64}$/.test(mfaKeyHex)) throw new Error("MFA_ENCRYPTION_KEY must be 64 hex characters");
const mfaKey = Buffer.from(mfaKeyHex, "hex");
const policyVersion = required("AUTH_POLICY_VERSION");
if (policyVersion.length > 50) throw new Error("AUTH_POLICY_VERSION is too long");
const accessSeconds = 900;
export const refreshSeconds = 7 * 24 * 60 * 60;
const issuer = "northern-lights";
const audience = "northern-lights-api";
const argonOptions = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const; const publicSelect = { id: true, username: true, firstName: true, lastName: true, middleName: true, role: true, status: true, studentProfile: { select: { groupId: true, membershipVerifiedAt: true } }, mfaCredential: { select: { enabledAt: true } } } satisfies Prisma.UserSelect;
type PublicUser = Prisma.UserGetPayload<{ select: typeof publicSelect }>;
type Tx = Prisma.TransactionClient;

// MARK: Errors and Helpers
export class AuthError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
function invalidLogin(): never { throw new AuthError(401, "INVALID_CREDENTIALS", "Неверные учётные данные"); }
function invalidSession(): never { throw new AuthError(401, "INVALID_SESSION", "Сессия недействительна"); }
function invalidRecovery(): never { throw new AuthError(400, "INVALID_RECOVERY", "Неверный или просроченный код восстановления"); }
function isUnique(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === "P2002"; }
function isConflict(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === "P2034"; }
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function newSecret(): string { return randomBytes(32).toString("base64url"); }
function equalHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex"); const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
function expiresAt(): Date { return new Date(Date.now() + refreshSeconds * 1000); }
function toUser(user: PublicUser) {
  const { mfaCredential, ...data } = user;
  return { ...data, mfaEnabled: Boolean(mfaCredential?.enabledAt) };
}
async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(fn, { isolationLevel: "Serializable" }); }
    catch (error) { if (!isConflict(error) || attempt >= 2) throw error; }
  }
}
let dummyHash: Promise<string> | undefined;
async function verifyPassword(username: string, password: string) {
  const user = await prisma.user.findUnique({ where: { username }, include: { mfaCredential: true } });
  const candidate = user?.passwordHash ?? await (dummyHash ??= argon2.hash(newSecret(), argonOptions));
  const valid = await argon2.verify(candidate, password);
  if (!user || !valid || user.status !== "ACTIVE") invalidLogin();
  return user;
}
async function revokeAll(tx: Tx, userId: string) {
  await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}
async function revokeResetTokens(tx: Tx, userId: string) {
  await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
}
function accessToken(userId: string, sessionId: string) {
  return jwt.sign({ sid: sessionId, kind: "access" }, jwtSecret, { algorithm: "HS256", subject: userId, issuer, audience, expiresIn: accessSeconds });
}
async function createSession(tx: Tx, user: PublicUser, deviceName?: string, familyId: string = randomUUID()) {
  const refreshToken = newSecret();
  const session = await tx.userSession.create({ data: { userId: user.id, familyId, refreshTokenHash: hash(refreshToken), deviceName: deviceName?.slice(0, 150) ?? null, expiresAt: expiresAt(), lastUsedAt: new Date() } });
  return { refreshToken, accessToken: accessToken(user.id, session.id), expiresIn: accessSeconds, user: toUser(user) };
}

// MARK: Register
export async function registrationOptions() {
  const groups = await prisma.studentGroup.findMany({ where: { isActive: true, specialty: { isActive: true } }, select: { id: true, code: true, specialty: { select: { id: true, name: true } } }, orderBy: { code: "asc" } });
  return { policyVersion, groups };
}
export async function register(input: RegisterInput) {
  if (input.policyVersion !== policyVersion) throw new AuthError(409, "POLICY_VERSION_CHANGED", "Обновите условия использования");
  const recoveryCode = newSecret();
  const passwordHash = await argon2.hash(input.password, argonOptions);
  try {
    return await transaction(async (tx) => {
      const group = await tx.studentGroup.findFirst({ where: { id: input.groupId, isActive: true, specialty: { isActive: true } }, select: { id: true } });
      if (!group) throw new AuthError(400, "INVALID_GROUP", "Учебная группа недоступна");
      const user = await tx.user.create({
        data: {
          username: input.username, passwordHash, firstName: input.firstName, lastName: input.lastName, middleName: input.middleName ?? null,
          role: "STUDENT", status: "ACTIVE", passwordRecoveryCodeHash: hash(recoveryCode),
          studentProfile: { create: { groupId: input.groupId } },
          consents: { create: [{ type: "PERSONAL_DATA", policyVersion }, { type: "PRIVACY_POLICY", policyVersion }, { type: "TERMS_OF_USE", policyVersion }] },
        }, select: publicSelect
      });
      return { user: toUser(user), recoveryCode };
    });
  } catch (error) {
    if (isUnique(error)) throw new AuthError(409, "USERNAME_TAKEN", "Имя пользователя уже занято");
    throw error;
  }
}

// MARK: MFA Crypto
function encryptSecret(secret: string, userId: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mfaKey, iv);
  cipher.setAAD(Buffer.from(userId));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}
function decryptSecret(data: Uint8Array, userId: string, version: number): string {
  if (version !== 1) throw new Error("Unsupported MFA encryption key version");
  const buf = Buffer.from(data);
  const decipher = createDecipheriv("aes-256-gcm", mfaKey, buf.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}
function totp(username: string, secret: OTPAuth.Secret) {
  return new OTPAuth.TOTP({ issuer: "Northern Lights", label: username, algorithm: "SHA1", digits: 6, period: 30, secret });
}
function getStep(userId: string, username: string, credential: { secretEncrypted: Uint8Array; encryptionKeyVersion: number; lastUsedStep: bigint | null }, otp: string): bigint {
  const timestamp = Date.now();
  const generator = totp(username, OTPAuth.Secret.fromBase32(decryptSecret(credential.secretEncrypted, userId, credential.encryptionKeyVersion)));
  const delta = generator.validate({ token: otp, timestamp, window: 1 });
  if (delta === null) throw new AuthError(401, "INVALID_MFA", "Неверный код аутентификатора");
  const step = BigInt(Math.floor(timestamp / 30000) + delta);
  if (credential.lastUsedStep !== null && step <= credential.lastUsedStep) throw new AuthError(401, "INVALID_MFA", "Код уже использован");
  return step;
}
function hashesFromJson(value: Prisma.JsonValue | null): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

// MARK: MFA Enrollment
export async function setupMfa(input: MfaSetupInput) {
  const user = await verifyPassword(input.username, input.password);
  const secret = new OTPAuth.Secret({ size: 20 });
  const encrypted = encryptSecret(secret.base32, user.id);
  await transaction(async (tx) => {
    const current = await tx.user.findUnique({ where: { id: user.id }, include: { mfaCredential: true } });
    if (!current || current.status !== "ACTIVE" || current.passwordHash !== user.passwordHash) invalidLogin();
    if (current.mfaCredential?.enabledAt) throw new AuthError(409, "MFA_ALREADY_ENABLED", "MFA уже настроена");
    await tx.mfaCredential.upsert({ where: { userId: user.id }, create: { userId: user.id, secretEncrypted: new Uint8Array(encrypted), encryptionKeyVersion: 1 }, update: { secretEncrypted: new Uint8Array(encrypted), encryptionKeyVersion: 1, lastUsedStep: null } });
  });
  return { secret: secret.base32, uri: totp(user.username, secret).toString() };
}
export async function confirmMfa(input: MfaConfirmInput) {
  const user = await verifyPassword(input.username, input.password);
  const recoveryCodes = Array.from({ length: 8 }, () => randomBytes(16).toString("hex"));
  await transaction(async (tx) => {
    const current = await tx.user.findUnique({ where: { id: user.id }, include: { mfaCredential: true } });
    if (!current || current.status !== "ACTIVE" || current.passwordHash !== user.passwordHash) invalidLogin();
    const credential = current.mfaCredential;
    if (!credential || credential.enabledAt) throw new AuthError(409, "MFA_SETUP_REQUIRED", "Нет незавершённой настройки MFA");
    if (Date.now() - credential.updatedAt.getTime() > 10 * 60 * 1000) throw new AuthError(409, "MFA_SETUP_EXPIRED", "Начните настройку MFA заново");
    const step = getStep(user.id, user.username, credential, input.otp);
    const changed = await tx.mfaCredential.updateMany({ where: { userId: user.id, enabledAt: null, updatedAt: credential.updatedAt }, data: { enabledAt: new Date(), lastUsedStep: step, recoveryCodeHashes: recoveryCodes.map(hash) } });
    if (changed.count !== 1) throw new AuthError(409, "MFA_SETUP_CHANGED", "Начните настройку MFA заново");
    await revokeAll(tx, user.id);
  });
  return { recoveryCodes };
}

// MARK: Login
export async function login(input: LoginInput, deviceName?: string) {
  const user = await verifyPassword(input.username, input.password);
  return transaction(async (tx) => {
    const current = await tx.user.findUnique({ where: { id: user.id }, include: { mfaCredential: true } });
    if (!current || current.status !== "ACTIVE" || current.passwordHash !== user.passwordHash) invalidLogin();
    const credential = current.mfaCredential;
    if (!credential?.enabledAt && current.role !== "STUDENT") throw new AuthError(403, "MFA_SETUP_REQUIRED", "Настройте Google Authenticator");
    if (credential?.enabledAt) {
      if (input.otp) {
        const step = getStep(current.id, current.username, credential, input.otp);
        const changed = await tx.mfaCredential.updateMany({ where: { userId: current.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] }, data: { lastUsedStep: step } });
        if (changed.count !== 1) throw new AuthError(401, "INVALID_MFA", "Код уже использован");
      } else if (input.recoveryCode) {
        const target = hash(input.recoveryCode);
        const codes = hashesFromJson(credential.recoveryCodeHashes);
        if (!codes.some((code) => equalHash(code, target))) throw new AuthError(401, "INVALID_MFA", "Неверный резервный код");
        await tx.mfaCredential.update({ where: { userId: current.id }, data: { recoveryCodeHashes: codes.filter((code) => !equalHash(code, target)) } });
      } else throw new AuthError(401, "MFA_REQUIRED", "Введите код Google Authenticator");
    }
    const profile = await tx.user.update({ where: { id: current.id }, data: { lastLoginAt: new Date() }, select: publicSelect });
    return createSession(tx, profile, deviceName);
  });
}

// MARK: Access Token
export async function authenticate(token: string) {
  let payload: string | jwt.JwtPayload;
  try { payload = jwt.verify(token, jwtSecret, { algorithms: ["HS256"], issuer, audience }); }
  catch { return invalidSession(); }
  if (typeof payload === "string" || payload.kind !== "access" || typeof payload.sub !== "string" || typeof payload.sid !== "string") invalidSession();
  const session = await prisma.userSession.findFirst({ where: { id: payload.sid, userId: payload.sub, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, include: { user: { select: publicSelect } } });
  if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) invalidSession();
  return { user: toUser(session.user), sessionId: session.id, familyId: session.familyId };
}

// MARK: Refresh Rotation
export async function refresh(token: string) {
  const result = await transaction(async (tx) => {
    const session = await tx.userSession.findUnique({ where: { refreshTokenHash: hash(token) }, include: { user: { select: publicSelect } } });
    if (!session) return null;
    const now = new Date();
    if (session.rotatedAt) {
      await tx.userSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: now } });
      return null;
    }
    if (session.revokedAt || session.expiresAt <= now || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) return null;
    const changed = await tx.userSession.updateMany({ where: { id: session.id, rotatedAt: null, revokedAt: null }, data: { rotatedAt: now } });
    if (changed.count !== 1) return null;
    return createSession(tx, session.user, session.deviceName ?? undefined, session.familyId);
  });
  if (!result) invalidSession();
  return result;
}

// MARK: Sessions
export async function logout(token: string) {
  await transaction(async (tx) => {
    const session = await tx.userSession.findUnique({ where: { refreshTokenHash: hash(token) }, select: { familyId: true } });
    if (session) await tx.userSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}
export async function logoutAll(userId: string) { await transaction((tx) => revokeAll(tx, userId)); }
export async function listSessions(userId: string, familyId: string) {
  const sessions = await prisma.userSession.findMany({ where: { userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, familyId: true, deviceName: true, createdAt: true, lastUsedAt: true, expiresAt: true }, orderBy: { lastUsedAt: "desc" } });
  return sessions.map(({ familyId: id, ...session }) => ({ ...session, current: id === familyId }));
}
export async function revokeSession(userId: string, sessionId: string, currentFamilyId: string) {
  return transaction(async (tx) => {
    const session = await tx.userSession.findFirst({ where: { id: sessionId, userId }, select: { familyId: true } });
    if (!session) throw new AuthError(404, "SESSION_NOT_FOUND", "Сессия не найдена");
    await tx.userSession.updateMany({ where: { userId, familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    return { current: session.familyId === currentFamilyId };
  });
}

// MARK: Password Recovery
export async function resetPassword(input: ResetPasswordInput) {
  const user = await prisma.user.findUnique({ where: { username: input.username }, select: { id: true, status: true, passwordRecoveryCodeHash: true } });
  if (!user || user.status !== "ACTIVE") invalidRecovery();
  if (input.recoveryCode && (!user.passwordRecoveryCodeHash || !equalHash(hash(input.recoveryCode), user.passwordRecoveryCodeHash))) invalidRecovery();
  if (input.resetToken) {
    const token = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hash(input.resetToken) } });
    if (!token || token.userId !== user.id || token.usedAt || token.revokedAt || token.expiresAt <= new Date()) invalidRecovery();
  }
  const newPasswordHash = await argon2.hash(input.newPassword, argonOptions);
  const recoveryCode = newSecret();
  await transaction(async (tx) => {
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current || current.status !== "ACTIVE") invalidRecovery();
    if (input.recoveryCode) {
      if (!current.passwordRecoveryCodeHash || !equalHash(hash(input.recoveryCode), current.passwordRecoveryCodeHash)) invalidRecovery();
    } else if (input.resetToken) {
      const changed = await tx.passwordResetToken.updateMany({ where: { userId: user.id, tokenHash: hash(input.resetToken), usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
      if (changed.count !== 1) invalidRecovery();
    } else invalidRecovery();
    await tx.user.update({ where: { id: user.id }, data: { passwordHash: newPasswordHash, passwordRecoveryCodeHash: hash(recoveryCode), passwordChangedAt: new Date() } });
    await revokeAll(tx, user.id);
    await revokeResetTokens(tx, user.id);
    // MARK: Invalidate Unconfirmed MFA
    await tx.mfaCredential.deleteMany({ where: { userId: user.id, enabledAt: null } });
  });
  return { recoveryCode };
}
export async function changePassword(userId: string, input: ChangePasswordInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status !== "ACTIVE" || !await argon2.verify(user.passwordHash, input.currentPassword)) invalidLogin();
  const passwordHash = await argon2.hash(input.newPassword, argonOptions);
  const recoveryCode = newSecret();
  await transaction(async (tx) => {
    const changed = await tx.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash, status: "ACTIVE" }, data: { passwordHash, passwordRecoveryCodeHash: hash(recoveryCode), passwordChangedAt: new Date() } });
    if (changed.count !== 1) invalidLogin();
    await revokeAll(tx, userId);
    await revokeResetTokens(tx, userId);
    await tx.mfaCredential.deleteMany({ where: { userId, enabledAt: null } });
  });
  return { recoveryCode };
}
