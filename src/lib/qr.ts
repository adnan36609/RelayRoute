import qrCodeCore from "qrcode/lib/core/qrcode";

export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

export interface QrSvgOptions {
  /** Quiet zone in modules. Defaults to 4. */
  margin?: number;
  /** Error correction level. Defaults to "M". */
  errorCorrectionLevel?: QrErrorCorrectionLevel;
  /** Rendered width/height in pixels. Defaults to 256. */
  size?: number;
  /** Module color. Defaults to black. */
  darkColor?: string;
  /** Background color. Defaults to white. */
  lightColor?: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clampMargin(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 4;
  }

  return Math.min(16, Math.max(0, Math.floor(value)));
}

function buildModulePath(
  modules: Uint8Array,
  moduleCount: number,
  margin: number,
): string {
  const segments: string[] = [];

  for (let row = 0; row < moduleCount; row += 1) {
    let runStart = -1;

    for (let col = 0; col <= moduleCount; col += 1) {
      const isDark =
        col < moduleCount && modules[row * moduleCount + col] === 1;

      if (isDark && runStart === -1) {
        runStart = col;
      } else if (!isDark && runStart !== -1) {
        const runLength = col - runStart;
        segments.push(
          `M${runStart + margin} ${row + margin}h${runLength}v1h-${runLength}z`,
        );
        runStart = -1;
      }
    }
  }

  return segments.join("");
}

/**
 * Generates a self-contained, dependency-free SVG QR code. The QR matrix is
 * produced by the installed `qrcode` encoder; the SVG wrapper is rendered here
 * so consumers get a small, clean, embeddable document without canvas or PNG
 * dependencies.
 */
export function generateQrSvg(url: string, options: QrSvgOptions = {}): string {
  const value = url?.trim();

  if (!value) {
    throw new Error("A non-empty URL is required to generate a QR code.");
  }

  const qr = qrCodeCore.create(value, {
    errorCorrectionLevel: options.errorCorrectionLevel ?? "M",
  });

  const margin = clampMargin(options.margin);
  const moduleCount = qr.modules.size;
  const totalModules = moduleCount + margin * 2;
  const size =
    options.size !== undefined && Number.isFinite(options.size)
      ? Math.max(1, Math.floor(options.size))
      : 256;
  const darkColor = escapeXml(options.darkColor ?? "#000000");
  const lightColor = escapeXml(options.lightColor ?? "#ffffff");
  const path = buildModulePath(qr.modules.data, moduleCount, margin);
  const label = escapeXml(`QR code for ${value}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"`,
    ` viewBox="0 0 ${totalModules} ${totalModules}" role="img"`,
    ` aria-label="${label}" shape-rendering="crispEdges">`,
    `<rect width="${totalModules}" height="${totalModules}" fill="${lightColor}"/>`,
    `<path d="${path}" fill="${darkColor}"/>`,
    `</svg>`,
  ].join("");
}
