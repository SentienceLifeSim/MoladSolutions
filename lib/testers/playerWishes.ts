// Server only: the owner's "Players Wishes" list (owner 2026-12-05). The same daily refresh that keeps
// the bug list (playerBugs.ts) keeps every wish and suggestion here instead of dropping it: a message
// about an idea already on the list adds its player and words, a new idea opens a new wish. Praise
// with no request is left out. Lives in desk_settings (wish_board, or WISH_BOARD_KEY on a preview).
import { getSetting, putSetting, clean, hash, type Quote } from "./boardUtil";

export const AREAS = ["Family", "Romance", "Royals", "Careers", "Money", "Pets", "Supernatural", "Looks", "School", "Crime", "Health", "Options", "Other"] as const;
export type Area = (typeof AREAS)[number];
export const WISH_STATUSES = ["open", "planned", "done", "no"] as const;
export type WishStatus = (typeof WISH_STATUSES)[number];

export type StoredWish = {
  id: string; title: string;
  /** One line for the sorter to match new messages against. Not shown: the page shows players' own words. */
  what: string;
  area: Area; players: number; quotes: Quote[]; firstAt: string; lastAt: string; status: WishStatus;
  /** Voices items this wish came from (moved bug items), so the Voices entry is not sorted again. */
  voicesIds?: string[];
  refs?: string[]; who?: string[];
};
export type WishBoard = { updatedAt?: string; lastRun?: { at: string; wishes: number; added: number; merged: number }; wishes: StoredWish[] };

export const wishKey = () => process.env.WISH_BOARD_KEY || "wish_board";

export async function loadWishes(): Promise<WishBoard> {
  const key = wishKey();
  let v = await getSetting<WishBoard>(key);
  if (!v && key !== "wish_board") v = await getSetting<WishBoard>("wish_board");
  return v && Array.isArray(v.wishes) ? v : { wishes: [] };
}

/** Save, keeping any status the owner set while a refresh was running. */
export async function saveWishes(b: WishBoard): Promise<void> {
  const now = await getSetting<WishBoard>(wishKey()).catch(() => null);
  const st = new Map((now?.wishes ?? []).map((w) => [w.id, w.status]));
  for (const w of b.wishes) { const s = st.get(w.id); if (s) w.status = s; }
  await putSetting(wishKey(), b);
}

export async function setWishStatus(id: string, status: WishStatus): Promise<boolean> {
  const b = await loadWishes();
  const w = b.wishes.find((x) => x.id === id);
  if (!w) return false;
  w.status = status;
  await putSetting(wishKey(), b);
  return true;
}

export const asArea = (s: unknown): Area => ((AREAS as readonly string[]).includes(String(s)) ? (s as Area) : "Other");
export const newWishId = (title: string, at: string) => `w-${hash(`${title}|${at}|${Math.random()}`)}`;

/** One line per wish for the sorter, numbered W1, W2... in list order. */
export function wishPrompt(ws: StoredWish[]): string {
  return ws.map((w, i) => {
    const said = w.quotes.slice(0, 2).map((q) => q.text.replace(/\s+/g, " ").slice(0, 140)).join(" / ");
    return `W${i + 1} [${w.area}] ${w.title}. ${w.what.slice(0, 160)}${said ? ` Players said: ${said}` : ""}`;
  }).join("\n");
}

export type NewWishDef = { key: string; title: string; what: string; area: string };
export type WishMsg = { id: string; at: string; text: string; source: string; player: string | null; shots: string[]; who: string | null; link?: string };

/** Adds one player message to a wish ("W3") or to a new wish key ("NW1"). Returns "merged", "added" or null. */
export function makeWishApplier(b: WishBoard, defs: NewWishDef[]) {
  const listed = [...b.wishes];
  const created = new Map<string, StoredWish>();
  const byKey = new Map(defs.map((d) => [String(d.key).trim(), d]));
  return (key: string | null | undefined, m: WishMsg): "merged" | "added" | null => {
    const k = String(key ?? "").trim();
    let w: StoredWish | undefined, out: "merged" | "added" = "merged";
    const n = /^W(\d+)$/.exec(k);
    if (n) w = listed[Number(n[1]) - 1];
    else if (created.has(k)) w = created.get(k);
    else if (byKey.has(k)) {
      const d = byKey.get(k)!;
      w = { id: newWishId(d.title, m.at), title: clean(d.title, 90), what: clean(d.what, 200), area: asArea(d.area), players: 0, quotes: [], firstAt: m.at, lastAt: m.at, status: "open", refs: [], who: [] };
      created.set(k, w); b.wishes.push(w); out = "added";
    }
    if (!w || (w.refs ?? []).includes(m.id)) return null;
    w.refs = [...(w.refs ?? []), m.id];
    const who = m.who ? hash(m.who) : null;
    if (!who || !(w.who ?? []).includes(who)) w.players += 1;
    if (who) w.who = [...new Set([...(w.who ?? []), who])];
    // The player's message exactly as sent.
    w.quotes.push({ text: m.text, source: m.source, at: m.at, player: m.player, shots: m.shots, ref: m.id, ...(m.link ? { link: m.link } : {}) });
    if (m.at < w.firstAt) w.firstAt = m.at;
    if (m.at > w.lastAt) w.lastAt = m.at;
    return out;
  };
}
