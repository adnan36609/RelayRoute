import { isBot as isUaBot } from "ua-parser-js/bot-detection";
import { UAParser } from "ua-parser-js";

export type TelemetryDevice = "Desktop" | "Mobile" | "Tablet" | "Bot";

export interface ParsedUserAgent {
  isBot: boolean;
  device: TelemetryDevice;
  browser: string;
  os: string;
}

export interface UtmParams {
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
}

const BOT_HEURISTIC_PATTERN =
  /\b(?:bot|crawler|crawl|spider|scraper|slurp|archiver|preview|fetcher|monitor|validator|headless|phantom(?:js)?|puppeteer|playwright|selenium|lighthouse|pagespeed|curl|wget|python-requests|python-urllib|go-http-client|axios|node-fetch|undici|postmanruntime|insomnia)/i;

const KNOWN_BOT_PATTERN =
  /(?:googlebot|bingbot|duckduckbot|yandex(?:bot)?|baiduspider|applebot|ahrefsbot|semrushbot|mj12bot|dotbot|barkrowler|bytespider|petalbot|gptbot|chatgpt-user|claudebot|anthropic-ai|ccbot|perplexitybot|google-extended|cohere-ai|youbot|amazonbot|facebookexternalhit|whatsapp|telegrambot|discordbot|slackbot|twitterbot|linkedinbot|pinterestbot|embedly|quora link preview)/i;

function detectBot(userAgent: string): boolean {
  if (isUaBot(userAgent)) {
    return true;
  }

  return (
    BOT_HEURISTIC_PATTERN.test(userAgent) ||
    KNOWN_BOT_PATTERN.test(userAgent)
  );
}

function resolveDevice(
  deviceType: string | undefined,
  isBot: boolean,
): TelemetryDevice {
  if (isBot) {
    return "Bot";
  }

  if (deviceType === "mobile") {
    return "Mobile";
  }

  if (deviceType === "tablet") {
    return "Tablet";
  }

  return "Desktop";
}

/**
 * Parses a User-Agent header into normalized analytics dimensions. Empty or
 * missing User-Agent strings are treated as automated traffic.
 */
export function parseUserAgentAndBot(
  userAgent: string | null,
): ParsedUserAgent {
  const normalizedUa = userAgent?.trim() ?? "";
  const result = new UAParser(normalizedUa).getResult();
  const isBot = normalizedUa.length > 0 && detectBot(normalizedUa);

  return {
    isBot,
    device: resolveDevice(result.device.type, isBot),
    browser: result.browser.name ?? "Unknown",
    os: result.os.name ?? "Unknown",
  };
}

function normalizeHostname(value: string): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`,
    );

    return url.hostname.toLowerCase().replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

function stripWww(hostname: string): string {
  return hostname.replace(/^www\./, "");
}

/**
 * Reduces a Referer header to just its hostname. Query strings, paths, invalid
 * URLs, and referrals from the app itself all collapse to `"Direct"`.
 */
export function normalizeReferrer(
  refererHeader: string | null,
  appHost?: string,
): string {
  const raw = refererHeader?.trim();

  if (!raw) {
    return "Direct";
  }

  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    return "Direct";
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");

  if (!hostname) {
    return "Direct";
  }

  const appHostname = appHost ? normalizeHostname(appHost) : null;

  if (
    appHostname &&
    stripWww(hostname) === stripWww(appHostname)
  ) {
    return "Direct";
  }

  return hostname;
}

/**
 * Builds a safe redirect target. Only `http:` and `https:` destinations are
 * accepted; unsafe or malformed URLs return `null`. UTM parameters are only
 * appended when absent and non-empty.
 */
export function buildRedirectUrl(
  destinationUrl: string,
  utm: UtmParams,
): string | null {
  let url: URL;

  try {
    url = new URL(destinationUrl);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  const utmEntries: Array<[string, string | null | undefined]> = [
    ["utm_source", utm.utmSource],
    ["utm_medium", utm.utmMedium],
    ["utm_campaign", utm.utmCampaign],
  ];

  for (const [key, value] of utmEntries) {
    const trimmed = value?.trim();

    if (trimmed && !url.searchParams.has(key)) {
      url.searchParams.set(key, trimmed);
    }
  }

  return url.toString();
}
