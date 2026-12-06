// Server only: pieces shared by the owner's Players reported bugs and Players Wishes lists.
import { createHash } from "node:crypto";
import { rest } from "./db";

/**
 * One player message, stored exactly as the player wrote it (owner 2026-12-05: "the ACTUAL feedback,
 * in the users' words"). Never an AI summary. ref is the feedback row (gf:<id>, vs:<id>) when known.
 */
export type Quote = {
  text: string; source: string; at: string | null;
  player?: string | null; shots?: string[]; ref?: string;
  /** Link back to the message where it lives (Discord). */
  link?: string;
};

export async function getSetting<T>(key: string): Promise<T | null> {
  const rows = await rest<{ value: T | null }[]>(`desk_settings?select=value&key=eq.${key}`);
  return rows[0]?.value ?? null;
}
export async function putSetting(key: string, value: unknown): Promise<void> {
  await rest("desk_settings?on_conflict=key", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: [{ key, value, updated_at: new Date().toISOString() }],
  });
}

/** Our own text (titles): no em dashes or spaced hyphen separators. Never used on player words. */
export const clean = (s: unknown, max: number) =>
  String(s ?? "").replace(/\s+[-–—]\s+/g, ", ").replace(/[—–]/g, ", ").replace(/\s+/g, " ").trim().slice(0, max);
export const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const hash = (s: string) => createHash("sha1").update(s.trim().toLowerCase()).digest("hex").slice(0, 10);

/** The name a player gave, never their email: "Teo teo@x.com" gives "Teo"; an email alone gives its first part. */
export function playerName(raw: string | null | undefined): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const words = s.split(/\s+/).filter((w) => !w.includes("@"));
  if (words.length) return words.join(" ").slice(0, 40);
  return s.split("@")[0].slice(0, 40) || null;
}
