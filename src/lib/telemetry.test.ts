import { describe, expect, it } from "vitest";

import {
  buildRedirectUrl,
  normalizeReferrer,
  parseUserAgentAndBot,
} from "@/lib/telemetry";

const CHROME_WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD_UA =
  "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const GOOGLEBOT_UA =
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const HEADLESS_CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36";

describe("parseUserAgentAndBot", () => {
  it("detects a desktop Chrome browser", () => {
    expect(parseUserAgentAndBot(CHROME_WINDOWS_UA)).toEqual({
      isBot: false,
      device: "Desktop",
      browser: "Chrome",
      os: "Windows",
    });
  });

  it("detects mobile Safari on iPhone", () => {
    expect(parseUserAgentAndBot(IPHONE_UA)).toEqual({
      isBot: false,
      device: "Mobile",
      browser: "Mobile Safari",
      os: "iOS",
    });
  });

  it("detects a tablet on iPad", () => {
    expect(parseUserAgentAndBot(IPAD_UA)).toEqual({
      isBot: false,
      device: "Tablet",
      browser: "Mobile Safari",
      os: "iOS",
    });
  });

  it("detects mobile Chrome on Android", () => {
    expect(parseUserAgentAndBot(ANDROID_UA)).toEqual({
      isBot: false,
      device: "Mobile",
      browser: "Mobile Chrome",
      os: "Android",
    });
  });

  it("flags Googlebot as a bot", () => {
    expect(parseUserAgentAndBot(GOOGLEBOT_UA)).toMatchObject({
      isBot: true,
      device: "Bot",
    });
  });

  it("uses heuristics to catch headless Chrome", () => {
    expect(parseUserAgentAndBot(HEADLESS_CHROME_UA)).toMatchObject({
      isBot: true,
      device: "Bot",
    });
  });

  it("treats curl as a bot and missing user agents as unknown desktops", () => {
    expect(parseUserAgentAndBot("curl/8.4.0")).toMatchObject({
      isBot: true,
      device: "Bot",
      browser: "Unknown",
      os: "Unknown",
    });

    expect(parseUserAgentAndBot("")).toEqual({
      isBot: false,
      device: "Desktop",
      browser: "Unknown",
      os: "Unknown",
    });

    expect(parseUserAgentAndBot(null)).toEqual({
      isBot: false,
      device: "Desktop",
      browser: "Unknown",
      os: "Unknown",
    });
  });
});

describe("normalizeReferrer", () => {
  it("returns Direct when the header is missing or empty", () => {
    expect(normalizeReferrer(null)).toBe("Direct");
    expect(normalizeReferrer("")).toBe("Direct");
    expect(normalizeReferrer("   ")).toBe("Direct");
  });

  it("returns Direct for invalid URLs", () => {
    expect(normalizeReferrer("not a valid url")).toBe("Direct");
    expect(normalizeReferrer("example.com/path")).toBe("Direct");
    expect(normalizeReferrer("about:blank")).toBe("Direct");
  });

  it("keeps only the hostname and strips path and query string", () => {
    expect(
      normalizeReferrer(
        "https://www.google.com/search?q=relayroute&utm_source=google",
      ),
    ).toBe("www.google.com");
    expect(
      normalizeReferrer(
        "https://news.ycombinator.com/item?id=123#comment",
      ),
    ).toBe("news.ycombinator.com");
    expect(normalizeReferrer("HTTPS://Example.COM/Path")).toBe(
      "example.com",
    );
  });

  it("collapses self-referrals to Direct", () => {
    expect(
      normalizeReferrer(
        "https://relayroute.com/dashboard?tab=links",
        "relayroute.com",
      ),
    ).toBe("Direct");

    expect(
      normalizeReferrer(
        "https://www.relayroute.com/dashboard",
        "https://relayroute.com",
      ),
    ).toBe("Direct");

    expect(
      normalizeReferrer(
        "http://localhost:3000/dashboard",
        "http://localhost:3000",
      ),
    ).toBe("Direct");
  });

  it("keeps external referrers when an app host is configured", () => {
    expect(
      normalizeReferrer("https://google.com/search?q=relayroute", "relayroute.com"),
    ).toBe("google.com");
  });
});

describe("buildRedirectUrl", () => {
  it("appends UTM parameters to the destination URL", () => {
    const result = buildRedirectUrl("https://example.com/page", {
      utmSource: "newsletter",
      utmMedium: "email",
      utmCampaign: "launch",
    });

    expect(result).not.toBeNull();

    const url = new URL(result!);
    expect(url.searchParams.get("utm_source")).toBe("newsletter");
    expect(url.searchParams.get("utm_medium")).toBe("email");
    expect(url.searchParams.get("utm_campaign")).toBe("launch");
  });

  it("preserves existing query parameters and hash fragments", () => {
    const result = buildRedirectUrl(
      "https://example.com/page?existing=1#section",
      { utmSource: "twitter" },
    );

    expect(result).not.toBeNull();

    const url = new URL(result!);
    expect(url.searchParams.get("existing")).toBe("1");
    expect(url.searchParams.get("utm_source")).toBe("twitter");
    expect(url.hash).toBe("#section");
  });

  it("does not overwrite UTM parameters already present on the URL", () => {
    const result = buildRedirectUrl(
      "https://example.com/page?utm_source=original&utm_medium=social",
      {
        utmSource: "replacement",
        utmMedium: "email",
        utmCampaign: "launch",
      },
    );

    expect(result).not.toBeNull();

    const url = new URL(result!);
    expect(url.searchParams.get("utm_source")).toBe("original");
    expect(url.searchParams.get("utm_medium")).toBe("social");
    expect(url.searchParams.get("utm_campaign")).toBe("launch");
  });

  it("ignores empty and null UTM values", () => {
    const result = buildRedirectUrl("https://example.com/page", {
      utmSource: "   ",
      utmMedium: null,
      utmCampaign: undefined,
    });

    expect(result).not.toBeNull();
    expect(new URL(result!).searchParams.toString()).toBe("");
  });

  it("rejects unsafe or malformed destination URLs", () => {
    expect(
      buildRedirectUrl("javascript:alert(1)", { utmSource: "x" }),
    ).toBeNull();
    expect(
      buildRedirectUrl("data:text/html,hello", { utmSource: "x" }),
    ).toBeNull();
    expect(buildRedirectUrl("ftp://example.com/file", {})).toBeNull();
    expect(buildRedirectUrl("/relative/path", {})).toBeNull();
    expect(buildRedirectUrl("not a url", {})).toBeNull();
  });

  it("allows both http and https destinations", () => {
    expect(buildRedirectUrl("http://example.com", {})).toBe(
      "http://example.com/",
    );
    expect(buildRedirectUrl("https://example.com", {})).toBe(
      "https://example.com/",
    );
  });
});
