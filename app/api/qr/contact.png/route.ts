import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { letterSetup } from "@/lib/letters";

export const dynamic = "force-dynamic";

/**
 * The QR code printed on letters. Public (Lob's printer fetches it), and it only ever encodes YOUR contact number from
 * the Letters page: a WhatsApp chat link if you said the number is on WhatsApp, otherwise a phone call link.
 */
export async function GET() {
  const s = await letterSetup();
  const digits = String(s.phone ?? "").replace(/\D/g, "");
  const target = digits.length >= 8 ? (s.whatsapp ? `https://wa.me/${digits}` : `tel:+${digits}`) : "https://wa.me/";
  const png = await QRCode.toBuffer(target, { type: "png", errorCorrectionLevel: "M", margin: 1, width: 600 });
  return new NextResponse(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" } });
}
