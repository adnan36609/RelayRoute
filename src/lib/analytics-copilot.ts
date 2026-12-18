import { GoogleGenerativeAI } from "@google/generative-ai";
import { z } from "zod";

import {
  ANALYTICS_DEVICES,
  ANALYTICS_GROUP_BYS,
  ANALYTICS_RANGES,
  parseAnalyticsFilters,
  type AnalyticsFilters,
  type AnalyticsGroupBy,
  type AnalyticsRange,
} from "@/lib/analytics-query";

export const CopilotPromptSchema = z.object({
  prompt: z.string().trim().min(1).max(500),
});

export type CopilotPrompt = z.infer<typeof CopilotPromptSchema>;

/**
 * Strict structured-output contract. Unknown keys are rejected so a model can
 * never smuggle SQL or other instructions through the filter object.
 */
export const CopilotFilterResultSchema = z
  .object({
    range: z.enum(ANALYTICS_RANGES).default("30d"),
    linkId: z.uuid().nullable().optional(),
    country: z.string().trim().max(100).nullable().optional(),
    device: z.enum(ANALYTICS_DEVICES).nullable().optional(),
    browser: z.string().trim().max(100).nullable().optional(),
    referrer: z.string().trim().max(200).nullable().optional(),
    includeBots: z.boolean().default(false),
    groupBy: z.enum(ANALYTICS_GROUP_BYS).default("day"),
    summaryNote: z.string().trim().min(1).max(500),
  })
  .strict();

export type CopilotFilterResult = z.infer<typeof CopilotFilterResultSchema>;

export interface CopilotAvailableLink {
  id: string;
  slug: string;
  title: string | null;
}

export interface InterpretAnalyticsResult {
  filters: AnalyticsFilters;
  summaryNote: string;
  source: "gemini" | "fallback";
}

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_NOTE_LENGTH = 500;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COUNTRY_ALIASES: Array<[string, string]> = [
  ["united states of america", "US"],
  ["united arab emirates", "AE"],
  ["united kingdom", "GB"],
  ["united states", "US"],
  ["south korea", "KR"],
  ["south africa", "ZA"],
  ["saudi arabia", "SA"],
  ["new zealand", "NZ"],
  ["netherlands", "NL"],
  ["switzerland", "CH"],
  ["bangladesh", "BD"],
  ["indonesia", "ID"],
  ["philippines", "PH"],
  ["singapore", "SG"],
  ["australia", "AU"],
  ["argentina", "AR"],
  ["colombia", "CO"],
  ["pakistan", "PK"],
  ["portugal", "PT"],
  ["germany", "DE"],
  ["nigeria", "NG"],
  ["canada", "CA"],
  ["mexico", "MX"],
  ["france", "FR"],
  ["brazil", "BR"],
  ["japan", "JP"],
  ["india", "IN"],
  ["italy", "IT"],
  ["spain", "ES"],
  ["kenya", "KE"],
  ["egypt", "EG"],
  ["turkey", "TR"],
  ["poland", "PL"],
  ["sweden", "SE"],
  ["norway", "NO"],
  ["denmark", "DK"],
  ["finland", "FI"],
  ["ireland", "IE"],
  ["austria", "AT"],
  ["chile", "CL"],
  ["america", "US"],
  ["usa", "US"],
  ["uk", "GB"],
  ["britain", "GB"],
  ["uae", "AE"],
];

const ISO_COUNTRY_PATTERN =
  /\b(?:US|CA|GB|DE|FR|IN|AU|JP|BR|NL|ES|IT|SG|MX|ZA|NG|PK|BD|ID|PH|KR|IE|SE|NO|DK|FI|PL|PT|CH|AT|NZ|AE|SA|TR|EG|KE|AR|CL|CO)\b/;

const REFERRER_ALIASES: Array<[RegExp, string]> = [
  [/\bgoogle\b/, "google"],
  [/\bduckduckgo\b/, "duckduckgo"],
  [/\bbing\b/, "bing"],
  [/\byahoo\b/, "yahoo"],
  [/\btwitter\b/, "twitter"],
  [/\bx\.com\b/, "x.com"],
  [/\blinkedin\b/, "linkedin"],
  [/\bfacebook\b/, "facebook"],
  [/\binstagram\b/, "instagram"],
  [/\breddit\b/, "reddit"],
  [/\bgithub\b/, "github"],
  [/\bhacker\s+news\b/, "ycombinator"],
  [/\bproduct\s*hunt\b/, "producthunt"],
  [/\bdirect\b/, "Direct"],
];

const BROWSER_ALIASES: Array<[RegExp, string]> = [
  [/\bchrome\b/, "Chrome"],
  [/\bsafari\b/, "Safari"],
  [/\bfirefox\b/, "Firefox"],
  [/\bedge\b/, "Edge"],
  [/\bopera\b/, "Opera"],
  [/\bbrave\b/, "Brave"],
  [/\bsamsung\s+internet\b/, "Samsung Internet"],
];

function truncateNote(note: string): string {
  return note.length <= MAX_NOTE_LENGTH
    ? note
    : `${note.slice(0, MAX_NOTE_LENGTH - 1)}…`;
}

function detectRange(prompt: string): AnalyticsRange {
  if (
    /\b(?:7|seven)\s*(?:d|days?)\b/.test(prompt) ||
    /\b(?:last|past|this)\s+week\b/.test(prompt) ||
    /\bweekly\b/.test(prompt)
  ) {
    return "7d";
  }

  if (
    /\b(?:90|ninety)\s*(?:d|days?)\b/.test(prompt) ||
    /\bquarter\b/.test(prompt) ||
    /\b(?:3|three)\s+months?\b/.test(prompt)
  ) {
    return "90d";
  }

  return "30d";
}

function detectDevice(
  prompt: string,
  allowBot: boolean = true,
): AnalyticsFilters["device"] {
  if (allowBot && /\b(?:bots?|crawlers?|spiders?)\b/.test(prompt)) {
    return "Bot";
  }

  if (/\b(?:tablets?|ipads?)\b/.test(prompt)) {
    return "Tablet";
  }

  if (/\b(?:mobiles?|phones?|android|ios)\b/.test(prompt)) {
    return "Mobile";
  }

  if (/\b(?:desktops?|laptops?|computers?)\b/.test(prompt)) {
    return "Desktop";
  }

  return undefined;
}

function detectGroupBy(prompt: string): AnalyticsGroupBy {
  if (/\b(?:by|per)\s+device\b|\bdevice\s+breakdown\b/.test(prompt)) {
    return "device";
  }

  if (
    /\b(?:by|per)\s+country\b|\bcountries\b|\bcountry\s+breakdown\b|\bgeograph/.test(
      prompt,
    )
  ) {
    return "country";
  }

  if (
    /\b(?:by|per)\s+(?:referr?er|source)\b|\breferr?ers?\b|\btraffic\s+sources?\b/.test(
      prompt,
    )
  ) {
    return "referrer";
  }

  if (
    /\b(?:by|per)\s+link\b|\btop\s+links?\b|\blink\s+breakdown\b/.test(prompt)
  ) {
    return "link";
  }

  return "day";
}

function detectCountry(prompt: string): string | undefined {
  for (const [alias, code] of COUNTRY_ALIASES) {
    if (new RegExp(`\\b${alias.replace(/\s+/g, "\\s+")}\\b`).test(prompt)) {
      return code;
    }
  }

  return ISO_COUNTRY_PATTERN.exec(prompt)?.[0];
}

function detectBrowser(prompt: string): string | undefined {
  return BROWSER_ALIASES.find(([pattern]) => pattern.test(prompt))?.[1];
}

function detectReferrer(prompt: string): string | undefined {
  return REFERRER_ALIASES.find(([pattern]) => pattern.test(prompt))?.[1];
}

function detectIncludeBots(prompt: string): boolean {
  return /\b(?:include|including|with)\s+bots?\b|\bbot\s+traffic\b|\ball\s+traffic\b/.test(
    prompt,
  );
}

function detectLink(
  prompt: string,
  availableLinks: CopilotAvailableLink[],
): string | undefined {
  const candidates = availableLinks
    .map((link) => ({
      id: link.id,
      terms: [link.slug, link.title ?? ""]
        .map((term) => term.trim().toLowerCase())
        .filter((term) => term.length >= 3),
    }))
    .filter((candidate) => candidate.terms.length > 0)
    .sort((left, right) => {
      const leftLength = Math.max(...left.terms.map((term) => term.length));
      const rightLength = Math.max(...right.terms.map((term) => term.length));

      return rightLength - leftLength;
    });

  for (const candidate of candidates) {
    if (candidate.terms.some((term) => prompt.includes(term))) {
      return candidate.id;
    }
  }

  return undefined;
}

function describeFilters(
  filters: AnalyticsFilters,
  availableLinks: CopilotAvailableLink[],
): string {
  const rangeLabel: Record<AnalyticsRange, string> = {
    "7d": "the last 7 days",
    "30d": "the last 30 days",
    "90d": "the last 90 days",
  };
  const parts = [`Showing clicks from ${rangeLabel[filters.range]}`];

  if (filters.linkId) {
    const link = availableLinks.find((item) => item.id === filters.linkId);

    if (link) {
      parts.push(`for ${link.slug}${link.title ? ` (${link.title})` : ""}`);
    }
  }

  if (filters.device) {
    parts.push(`on ${filters.device}`);
  }

  if (filters.browser) {
    parts.push(`in ${filters.browser}`);
  }

  if (filters.country) {
    parts.push(`from ${filters.country}`);
  }

  if (filters.referrer) {
    parts.push(`referred by ${filters.referrer}`);
  }

  parts.push(
    filters.includeBots
      ? "including bot traffic"
      : "excluding bot traffic",
  );

  if (filters.groupBy !== "day") {
    parts.push(`grouped by ${filters.groupBy}`);
  }

  return truncateNote(`${parts.join(", ")}.`);
}

/**
 * Deterministic, offline parser. It never echoes the prompt verbatim and only
 * produces values from the closed filter vocabulary.
 */
export function interpretAnalyticsQueryWithRules(
  prompt: string,
  availableLinks: CopilotAvailableLink[] = [],
): InterpretAnalyticsResult {
  const normalized = prompt.toLowerCase();
  const groupBy = detectGroupBy(normalized);
  const includeBots = detectIncludeBots(normalized);
  // "include bots" broadens the audience; only explicit bot-only phrasing
  // should also narrow the device dimension to Bot.
  const explicitBotDevice =
    /\b(?:only|just)\s+(?:bots?|crawlers?|spiders?)\b|\b(?:bots?|crawlers?|spiders?)\s+only\b|\bbot\s+(?:clicks?|device|visits?)\b/.test(
      normalized,
    );
  const device = detectDevice(
    normalized,
    !includeBots || explicitBotDevice,
  );
  const filters = parseAnalyticsFilters({
    range: detectRange(normalized),
    linkId: detectLink(normalized, availableLinks),
    country: detectCountry(normalized),
    device,
    browser: detectBrowser(normalized),
    referrer: detectReferrer(normalized),
    includeBots: includeBots || device === "Bot",
    groupBy,
  });

  return {
    filters,
    summaryNote: describeFilters(filters, availableLinks),
    source: "fallback",
  };
}

function getGeminiModelName(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

function getGeminiTimeoutMs(): number {
  const configured = Number(process.env.GEMINI_TIMEOUT_MS);

  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_TIMEOUT_MS;
}

function buildGeminiPrompt(
  prompt: string,
  availableLinks: CopilotAvailableLink[],
): string {
  const linkList = availableLinks.length
    ? availableLinks
        .map(
          (link) =>
            `- id=${link.id} slug=${link.slug} title=${link.title ?? "(none)"}`,
        )
        .join("\n")
    : "- (no links available)";

  return [
    "You convert natural-language questions about link click analytics into JSON filters.",
    "Return ONLY a single JSON object. Do not use markdown. Never write SQL and never query a database.",
    "Allowed keys:",
    '- range: "7d" | "30d" | "90d"',
    "- linkId: a UUID from the available links below, or null",
    "- country: string ISO-3166 alpha-2 code or country name fragment, or null",
    '- device: "Desktop" | "Mobile" | "Tablet" | "Bot" or null',
    "- browser: browser name fragment or null",
    "- referrer: referrer hostname fragment or null",
    "- includeBots: boolean",
    '- groupBy: "day" | "device" | "country" | "referrer" | "link"',
    "- summaryNote: one short sentence describing the applied filters",
    "Omit filters the user did not mention. Never invent link IDs.",
    "",
    "Available links:",
    linkList,
    "",
    `Question: ${prompt}`,
  ].join("\n");
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);

  if (fenced?.[1]) {
    return fenced[1].trim();
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");

  if (start !== -1 && end > start) {
    return trimmed.slice(start, end + 1);
  }

  return trimmed;
}

function normalizeLinkReference(
  candidate: unknown,
  availableLinks: CopilotAvailableLink[],
): unknown {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !("linkId" in candidate)
  ) {
    return candidate;
  }

  const record = candidate as Record<string, unknown>;
  const rawLinkId = record.linkId;

  if (typeof rawLinkId !== "string" || rawLinkId.trim() === "") {
    return { ...record, linkId: null };
  }

  const normalized = rawLinkId.trim();

  if (UUID_PATTERN.test(normalized)) {
    const exists = availableLinks.some((link) => link.id === normalized);

    return exists ? { ...record, linkId: normalized } : { ...record, linkId: null };
  }

  const match = availableLinks.find(
    (link) =>
      link.slug.toLowerCase() === normalized.toLowerCase() ||
      link.title?.toLowerCase() === normalized.toLowerCase(),
  );

  return { ...record, linkId: match?.id ?? null };
}

function toAnalyticsFilters(result: CopilotFilterResult): AnalyticsFilters {
  return parseAnalyticsFilters({
    range: result.range,
    linkId: result.linkId ?? undefined,
    country: result.country ?? undefined,
    device: result.device ?? undefined,
    browser: result.browser ?? undefined,
    referrer: result.referrer ?? undefined,
    includeBots: result.includeBots,
    groupBy: result.groupBy,
  });
}

async function queryGemini(
  prompt: string,
  availableLinks: CopilotAvailableLink[],
  apiKey: string,
): Promise<CopilotFilterResult | null> {
  const client = new GoogleGenerativeAI(apiKey);
  const model = client.getGenerativeModel({
    model: getGeminiModelName(),
    generationConfig: {
      responseMimeType: "application/json",
      temperature: 0.1,
    },
  });

  const response = await model.generateContent(
    buildGeminiPrompt(prompt, availableLinks),
    { timeout: getGeminiTimeoutMs() },
  );
  const text = response.response.text();
  const parsedJson: unknown = JSON.parse(stripJsonFences(text));
  const normalizedJson = normalizeLinkReference(parsedJson, availableLinks);
  const parsed = CopilotFilterResultSchema.safeParse(normalizedJson);

  return parsed.success ? parsed.data : null;
}

/**
 * Interprets a natural-language analytics question. Gemini is used only when
 * configured and only to produce a validated filter object; any missing key,
 * SDK failure, timeout, or malformed output falls back to deterministic rules.
 */
export async function interpretAnalyticsQuery(
  prompt: string,
  availableLinks: CopilotAvailableLink[] = [],
): Promise<InterpretAnalyticsResult> {
  const normalizedPrompt = prompt.trim();
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (apiKey && normalizedPrompt) {
    try {
      const result = await queryGemini(
        normalizedPrompt,
        availableLinks,
        apiKey,
      );

      if (result) {
        const filters = toAnalyticsFilters(result);

        return {
          filters,
          summaryNote: truncateNote(
            result.summaryNote ||
              describeFilters(filters, availableLinks),
          ),
          source: "gemini",
        };
      }
    } catch (error) {
      console.warn("Analytics copilot fell back to rules", {
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  return interpretAnalyticsQueryWithRules(normalizedPrompt, availableLinks);
}
