import { eventType, Inngest } from "inngest";
import { z } from "zod";

export const linkClickedEventSchema = z.object({
  eventId: z.string().min(1),
  linkId: z.uuid(),
  workspaceId: z.uuid(),
  clickedAt: z.iso.datetime(),
  userAgent: z.string().nullable(),
  referer: z.string().nullable(),
  country: z.string(),
  city: z.string(),
});

export type LinkClickedEventData = z.infer<typeof linkClickedEventSchema>;

export const linkClickedEvent = eventType("relayroute/link.clicked", {
  schema: linkClickedEventSchema,
});

export const inngest = new Inngest({ id: "relayroute" });
