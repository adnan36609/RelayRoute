import { z } from "zod";

/**
 * Validates and normalizes a destination URL. Only `http:` and `https:` are
 * accepted; returns `null` for malformed or unsafe values.
 */
export function normalizeHttpDestination(value: string): string | null {
  try {
    const url = new URL(value.trim());

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}

export const linkFieldsSchema = z.object({
  destinationUrl: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => normalizeHttpDestination(value) !== null, {
      message: "Destination must be a valid http(s) URL.",
    }),
  title: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  utmSource: z.string().trim().max(200).nullable().optional(),
  utmMedium: z.string().trim().max(200).nullable().optional(),
  utmCampaign: z.string().trim().max(200).nullable().optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const createLinkSchema = linkFieldsSchema.extend({
  slug: z.string().trim().min(1).max(80).optional(),
});

export const updateLinkSchema = linkFieldsSchema.partial().extend({
  slug: z.string().trim().min(1).max(80).optional(),
});

export type LinkFieldsInput = z.infer<typeof linkFieldsSchema>;
export type CreateLinkInput = z.infer<typeof createLinkSchema>;
export type UpdateLinkInput = z.infer<typeof updateLinkSchema>;
