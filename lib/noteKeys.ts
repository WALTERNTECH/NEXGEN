/*
 * The WhatsApp message categories you save a message for in Settings. Shared by the server and the browser.
 * A lead's category: cleared, or else tax / commercial debt / lawsuit, in its language (Portuguese for Brazil).
 */

export type NoteKey = "tax_en" | "debt_en" | "suit_en" | "cleared_en" | "tax_pt" | "suit_pt" | "cleared_pt";

export const NOTE_KEYS: { key: NoteKey; label: string; lang: "en" | "pt" }[] = [
  { key: "tax_pt", label: "Brazil — federal tax debt", lang: "pt" },
  { key: "suit_pt", label: "Brazil — tax debt in court", lang: "pt" },
  { key: "cleared_pt", label: "Brazil — cleared debts", lang: "pt" },
  { key: "tax_en", label: "US — tax debt", lang: "en" },
  { key: "debt_en", label: "US — commercial debt (charged-off loans)", lang: "en" },
  { key: "suit_en", label: "US — lawsuits", lang: "en" },
  { key: "cleared_en", label: "US — cleared debts", lang: "en" },
];

export const NOTE_KEY_NAME = Object.fromEntries(NOTE_KEYS.map((k) => [k.key, k.label])) as Record<NoteKey, string>;
