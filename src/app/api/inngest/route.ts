import { serve } from "inngest/next";

import { inngest } from "@/inngest/client";
import { deactivateExpiredLinksJob } from "@/inngest/functions/deactivate-expired-links";
import { ingestLinkClick } from "@/inngest/functions/ingest-click";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [ingestLinkClick, deactivateExpiredLinksJob],
});
