import { connection, NextResponse } from "next/server";

export async function GET(): Promise<NextResponse> {
  await connection();

  return NextResponse.json({
    status: "ok",
    service: "relayroute",
    timestamp: new Date().toISOString(),
  });
}
