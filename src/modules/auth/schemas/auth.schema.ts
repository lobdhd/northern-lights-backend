import { z } from "zod";

// MARK: Common Fields
const username = z.string().trim().toLowerCase().min(3).max(80).regex(/^[a-z0-9._-]+$/);
const password = z.string().min(12).max(128);
const currentPassword = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(100);
const otp = z.string().regex(/^\d{6}$/);
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const recovery = z.string().regex(/^[a-fA-F0-9]{32}$/).transform((v) => v.toLowerCase());
export const sessionIdSchema = z.string().uuid();

// MARK: Registration
export const registerSchema = z.object({
  username, password, firstName: name, lastName: name, middleName: name.optional(),
  groupId: z.string().uuid(),
  acceptPersonalData: z.literal(true), acceptPrivacyPolicy: z.literal(true), acceptTerms: z.literal(true),
  policyVersion: z.string().trim().min(1).max(50),
}).strict();

// MARK: Login
export const loginSchema = z.object({
  username, password: currentPassword, otp: otp.optional(), recoveryCode: recovery.optional(),
}).strict().refine((v) => !(v.otp && v.recoveryCode), { message: "Use one MFA method" });

// MARK: Password
export const resetPasswordSchema = z.object({
  username, recoveryCode: secret.optional(), resetToken: secret.optional(), newPassword: password,
}).strict().refine((v) => Boolean(v.recoveryCode) !== Boolean(v.resetToken), { message: "Provide one recovery credential" });
export const changePasswordSchema = z.object({ currentPassword, newPassword: password }).strict();

// MARK: MFA
export const mfaSetupSchema = z.object({ username, password: currentPassword }).strict();
export const mfaConfirmSchema = mfaSetupSchema.extend({ otp }).strict();
export const refreshTokenSchema = secret;
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type MfaSetupInput = z.infer<typeof mfaSetupSchema>;
export type MfaConfirmInput = z.infer<typeof mfaConfirmSchema>;
