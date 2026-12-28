import { z } from "zod";
import { cloudProviderSchema } from "./runsIn";

/**
 * What a person allows a project's tasks at cloud providers
 * (docs/worker-environments.md, "Cloud sandboxes"). Only a click in Settings
 * writes it; no file of the project and no agent can.
 */

/** Long enough for a quiet build, and at most the hour E2B's free plan runs a machine for. */
export const LEASE_MINUTES = [15, 30, 60] as const;
export const DEFAULT_LEASE_MINUTES = 30;
export const DEFAULT_LIMIT_USD = 10;
export const MOST_LIMIT_USD = 10_000;

export const cloudLimitsSchema = z.object({
  /** The most a project's machines may cost in one calendar month, in US dollars. */
  limitUsd: z.number().positive().max(MOST_LIMIT_USD),
  /** How long a machine runs on after the crewmate last worked in it. */
  leaseMinutes: z.union(LEASE_MINUTES.map((minutes) => z.literal(minutes))),
});
export type CloudLimits = z.infer<typeof cloudLimitsSchema>;

/** How a provider's key is kept: `refused` once the provider last turned it down. */
export const cloudKeySchema = z.enum(["none", "kept", "refused"]);
export type CloudKey = z.infer<typeof cloudKeySchema>;

export const cloudAccountsSchema = z.object({
  /** Whether the first mate's computer can keep a key at all. */
  canKeep: z.boolean(),
  keys: z.record(cloudProviderSchema, cloudKeySchema),
});
export type CloudAccounts = z.infer<typeof cloudAccountsSchema>;

/** One project's terms and this month's use, as Settings shows them. */
export const cloudProjectSchema = cloudLimitsSchema.extend({
  /** The providers the person said its code may go to. */
  allowed: z.array(cloudProviderSchema),
  /** What its machines cost this month, with what the running ones may still cost. */
  usedUsd: z.number().nonnegative(),
});
export type CloudProject = z.infer<typeof cloudProjectSchema>;

/** The person's click: the limits, and the provider they allow with it, if any. */
export const cloudChoiceSchema = cloudLimitsSchema.extend({
  allow: cloudProviderSchema.optional(),
});
export type CloudChoice = z.infer<typeof cloudChoiceSchema>;

/** What came of a key a person added. */
export const cloudKeyAddedSchema = z.enum(["added", "empty", "no-secrets", "locked", "refused"]);
export type CloudKeyAdded = z.infer<typeof cloudKeyAddedSchema>;
