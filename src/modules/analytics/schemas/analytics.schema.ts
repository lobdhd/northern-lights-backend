import { z } from "zod";

export const personalAnalyticsSchema = z.object({}).strict();
export const adminAnalyticsSchema = z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/).optional() }).strict();
export type AdminAnalyticsInput = z.infer<typeof adminAnalyticsSchema>;
