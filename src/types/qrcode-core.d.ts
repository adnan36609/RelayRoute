declare module "qrcode/lib/core/qrcode" {
  export interface QrBitMatrix {
    size: number;
    data: Uint8Array;
    get(row: number, col: number): number;
  }

  export interface QrCodeSymbol {
    modules: QrBitMatrix;
    version: number;
    errorCorrectionLevel: { bit: number };
    maskPattern: number;
    segments: unknown[];
  }

  export interface QrCodeCreateOptions {
    version?: number;
    errorCorrectionLevel?: "L" | "M" | "Q" | "H" | { bit: number };
    maskPattern?: number;
    toSJISFunc?: (codePoint: string) => number;
  }

  const qrCodeCore: {
    create(data: string, options?: QrCodeCreateOptions): QrCodeSymbol;
  };

  export = qrCodeCore;
}
