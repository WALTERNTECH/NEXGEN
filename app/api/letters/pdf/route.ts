import { NextResponse } from "next/server";
import { letterPdf } from "@/lib/letters";

export const dynamic = "force-dynamic";

/** Opens Lob's PDF of a letter (asks Lob for a fresh link each time; theirs expire after 30 days). */
export async function GET(req: Request) {
  const lob = new URL(req.url).searchParams.get("lob") ?? "";
  try {
    const url = await letterPdf(lob);
    if (!url) return new NextResponse("No PDF for that letter", { status: 404 });
    return NextResponse.redirect(url);
  } catch (e) {
    return new NextResponse((e as Error).message, { status: 502 });
  }
}
