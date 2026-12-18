import { randomUUID } from "node:crypto";

import { after, NextResponse, type NextRequest } from "next/server";

import { inngest, linkClickedEvent } from "@/inngest/client";
import { getLinkBySlug } from "@/lib/link-cache";
import { enforceRateLimit } from "@/lib/rate-limit-rules";
import { buildRedirectUrl } from "@/lib/telemetry";

const PROBE_SLUGS = new Set([
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "apple-touch-icon-precomposed.png",
  "robots.txt",
  "sitemap.xml",
  "manifest.json",
  "manifest.webmanifest",
  "site.webmanifest",
  "browserconfig.xml",
  "ads.txt",
  "security.txt",
]);

const ASSET_EXTENSION_PATTERN =
  /\.(?:ico|png|jpe?g|gif|svg|webp|avif|css|js|mjs|map|txt|xml|json|webmanifest)$/i;

function isAssetProbe(slug: string): boolean {
  const normalized = slug.toLowerCase();

  return (
    PROBE_SLUGS.has(normalized) ||
    normalized.startsWith(".well-known") ||
    ASSET_EXTENSION_PATTERN.test(normalized)
  );
}

function noStoreJson(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function decodeHeaderValue(value: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function getClientIp(request: { headers: Headers }): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const forwardedIp = forwardedFor?.split(",")[0]?.trim();

  if (forwardedIp) {
    return forwardedIp;
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

function getCountry(request: NextRequest): string {
  return (
    request.headers.get("x-vercel-ip-country") ??
    request.headers.get("cf-ipcountry") ??
    "Unknown"
  );
}

function getCity(request: NextRequest): string {
  return (
    decodeHeaderValue(request.headers.get("x-vercel-ip-city")) ??
    decodeHeaderValue(request.headers.get("cf-ipcity")) ??
    "Unknown"
  );
}

function queueClickEvent(
  request: NextRequest,
  link: NonNullable<Awaited<ReturnType<typeof getLinkBySlug>>>,
): void {
  const event = linkClickedEvent.create({
    eventId: randomUUID(),
    linkId: link.id,
    workspaceId: link.workspaceId,
    clickedAt: new Date().toISOString(),
    userAgent: request.headers.get("user-agent"),
    referer: request.headers.get("referer"),
    country: getCountry(request),
    city: getCity(request),
  });

  // Schedule the enqueue after the 302 has been sent. `after` runs in the
  // request's background context, so telemetry latency never delays the
  // visitor and a failure cannot turn a valid redirect into an error.
  after(async () => {
    try {
      await inngest.send(event);
    } catch (error) {
      console.error("Failed to enqueue link click event", {
        slug: link.slug,
        error,
      });
    }
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;
  const normalizedSlug = slug.trim();

  if (!normalizedSlug || isAssetProbe(normalizedSlug)) {
    return noStoreJson({ error: "Not found" }, 404);
  }

  const limited = await enforceRateLimit("redirectByIp", [
    getClientIp(request),
  ]).catch(() => null);

  if (limited) {
    return limited;
  }

  const link = await getLinkBySlug(normalizedSlug).catch(() => null);

  if (!link || !link.isActive) {
    return noStoreJson({ error: "Link not found" }, 404);
  }

  if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) {
    return noStoreJson({ error: "This link has expired" }, 410);
  }

  const targetUrl = buildRedirectUrl(link.destinationUrl, {
    utmSource: link.utmSource,
    utmMedium: link.utmMedium,
    utmCampaign: link.utmCampaign,
  });

  if (!targetUrl) {
    console.error("Link has an invalid or unsafe destination URL", {
      slug: link.slug,
      destinationUrl: link.destinationUrl,
    });

    return noStoreJson({ error: "Link destination is invalid" }, 500);
  }

  queueClickEvent(request, link);

  const response = NextResponse.redirect(targetUrl, { status: 302 });
  response.headers.set("Cache-Control", "no-store");

  return response;
}
