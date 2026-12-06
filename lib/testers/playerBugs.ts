// Server only: keeps the owner's "Players reported bugs" list current. Once a day (Vercel Cron,
// 7 AM Chicago) and on the owner's Refresh now button, feedback that arrived since the last run
// goes to Claude with the current list. Claude sorts each message into a bug or a wish, matches
// bugs to list items (adding the player's words) or opens new items, and links new Voices bug
// entries. Wishes and suggestions go to the Players Wishes list (playerWishes.ts) in the same call.
// Quotes are always the player's own message, word for word (owner 2026-12-05). It never marks anything fixed: fixed comes only from the Voices item status (the
// owner's check circle or our ship notes). The list lives in desk_settings on the Sentience
// project; BUG_BOARD_KEY lets a preview deploy write a copy instead of the live list.
import Anthropic from "@anthropic-ai/sdk";
import { MODEL } from "@/lib/assist/claude";
import { rest } from "./db";
import { getSetting, putSetting, clean, norm, hash, playerName, type Quote } from "./boardUtil";
import { fetchDiscordSince } from "./discordSuggestions";
import { loadWishes, saveWishes, wishPrompt, makeWishApplier, AREAS, type WishBoard, type NewWishDef, type WishMsg } from "./playerWishes";

export const LEVELS = ["critical", "high", "medium", "low"] as const;
export type Level = (typeof LEVELS)[number];
export type { Quote };
export type StoredBug = {
  rank: number; level: Level; title: string; voicesId: string | null; players: number; why: string; cause: string | null;
  quotes: Quote[]; firstReportedAt?: string; lastReportedAt?: string;
  /** Feedback rows already counted here (gf:<id>, vs:<id>), so a message is never counted twice. */
  refs?: string[];
  /** Short hashes of the players counted here, so one player writing twice is still one player. */
  who?: string[];
};
export type RunLog = { at: string; reports: number; bugs: number; added: number; merged: number; wishes: number; wishesAdded: number; wishesMerged: number; linked: number; inTokens: number; outTokens: number; costUsd: number; model: string; more: boolean };
export type StoredBoard = { release?: string; since?: string; updatedAt?: string; refreshedAt?: string; lastRun?: RunLog; bugs: StoredBug[] };

export const boardKey = () => process.env.BUG_BOARD_KEY || "bug_board";
const cursorKey = () => `${boardKey()}_cursor`;
/** The first run catches up everything since the last hand update (version 5.54 went live Oct 22; the form log starts Oct 24). */
const START = "2026-10-24T00:00:00Z";
const BATCH = 45; // messages per Claude call
const MAX_BATCHES = 5; // per run, so one run stays well inside the function time limit
const STALE_LOCK_MS = 6 * 60 * 1000;
const ORDER: Record<Level, number> = { critical: 0, high: 1, medium: 2, low: 3 };

const client = new Anthropic();

export async function loadBoard(): Promise<StoredBoard | null> {
  const key = boardKey();
  let v = await getSetting<StoredBoard>(key);
  // A preview copy starts from the live list the first time.
  if (!v && key !== "bug_board") v = await getSetting<StoredBoard>("bug_board");
  return v && Array.isArray(v.bugs) ? v : null;
}

type Report = WishMsg & { ref: string; hint: string };
type VoicesEntry = { ref: string; id: string; at: string; title: string; detail: string };

/** Everything that arrived after the cursor, oldest first. */
async function fetchSince(cursor: string) {
  const c = encodeURIComponent(cursor);
  const [gf, vs, vi] = await Promise.all([
    rest<{ id: string; created_at: string; rating: number | null; category: string | null; comment: string | null; player_name: string | null; player_email: string | null; user_id: string | null; attachments: { url?: string }[] | null }[]>(
      `game_feedback?select=id,created_at,rating,category,comment,player_name,player_email,user_id,attachments&created_at=gt.${c}&order=created_at.asc&limit=500`),
    // Voices form posts; the in game form mirrors itself here as gf:<id>, already read above.
    rest<{ id: number; created_at: string; type: string; title: string | null; detail: string | null; contact: string | null; device_id: string | null; screenshots: string[] | null }[]>(
      `voices_submissions?select=id,created_at,type,title,detail,contact,device_id,screenshots&created_at=gt.${c}&or=(ip_hash.is.null,ip_hash.not.like.gf:*)&order=created_at.asc&limit=500`),
    // Bug entries on the public Voices board (some come from Discord or Reddit, not the forms).
    rest<{ id: string; created_at: string; title: string; detail: string | null; status: string }[]>(
      `voices_items?select=id,created_at,title,detail,status&type=eq.bug&created_at=gt.${c}&order=created_at.asc&limit=500`),
  ]);
  const reports: Omit<Report, "ref">[] = [];
  for (const r of gf) {
    const text = r.comment ?? "";
    if (!text.trim()) continue;
    const shots = (Array.isArray(r.attachments) ? r.attachments : []).map((a) => a?.url).filter((u): u is string => typeof u === "string");
    reports.push({ id: `gf:${r.id}`, at: r.created_at, text, source: "In game feedback", player: playerName(r.player_name), shots, who: r.user_id || r.player_email, hint: `form tab: ${r.category ?? "none"}, rating ${r.rating ?? "none"}` });
  }
  for (const r of vs) {
    let text = vsText(r.title, r.detail);
    // Posted by us for a player (from Discord): keep only the player's quoted words, never our notes.
    if (!r.device_id && !r.contact) text = [...text.matchAll(/["“]([^"”]{15,})["”]/g)].map((m) => m[1]).join("\n\n");
    if (!text.trim()) continue;
    const shots = (Array.isArray(r.screenshots) ? r.screenshots : []).filter((u): u is string => typeof u === "string");
    reports.push({ id: `vs:${r.id}`, at: r.created_at, text, source: "Voices", player: playerName(r.contact), shots, who: r.device_id || r.contact, hint: `sent as: ${r.type}` });
  }
  // #suggestions on Discord (the only channel read). A Discord outage skips it for this run, logged.
  const dc = await fetchDiscordSince(cursor).catch((e) => { console.error("[player bugs refresh] discord", String((e as Error)?.message ?? e)); return []; });
  for (const m of dc) reports.push(m);
  const voices = vi.filter((v) => v.status !== "shipped" && v.status !== "declined").map((v) => ({ id: v.id, at: v.created_at, title: v.title, detail: (v.detail ?? "").trim() }));
  return { reports, voices };
}

/** A Voices form post as the player wrote it: the detail, with the title first when the detail does not start with it. */
export function vsText(title: string | null, detail: string | null): string {
  const t = (title ?? "").trim(), d = detail ?? "";
  if (!t) return d;
  return d.trim().startsWith(t.replace(/…$/, "")) ? d : [t, d].filter((x) => x.trim()).join("\n");
}

const SYSTEM = `You keep the bug list for Sentience, a life simulation game for iPhone and Android. Players send messages from the in game feedback form and the public Voices board. Most are praise or wishes; some describe bugs.

For every player message decide:
- kind "bug": only when something is broken: a crash or freeze, the game will not open, a wrong result compared with what the game itself promises or shows, items, money, progress or purchases lost or not delivered, buttons that do nothing, events or screens stuck.
- kind "wish": anything that works as designed, or asks for something new or different, is a wish, even when the player calls it a bug. That covers requests, suggestions, balance opinions, realism complaints ("parents should age", "this should cost less"), language requests and questions about how something works.
- kind "praise" or "other": thanks, compliments, empty or unreadable text, with no request in it.
If a message holds both praise and a bug, it is a bug. If it holds praise and a request, it is a wish.

For each bug, find the list item about the same problem (same broken thing, even if worded differently, on another pet, character or device) and give its number like "#7". Prefer matching an existing item over opening a new one. Only when nothing on the list fits, open a new item: give it a key "N1", "N2"... and put it in new_items. Several messages about the same new problem share one new key.

New items: title in plain words a player would use (under 70 characters), why = what goes wrong for the player (one or two short sentences), level:
- critical: crashes, freezes, the game will not open, saves or progress or money lost, purchases or tokens taken without delivering, age up or starting a life blocked.
- high: a whole feature, career, pack or purchase does not work, or a frequent action gives a clearly wrong result.
- medium: wrong but playable; one option misbehaves; odd outcomes.
- low: looks, wording, small layout issues.

For each wish, find the wish list item about the same idea and give its number like "W4". Prefer matching an existing wish over opening a new one; the same idea in other words is the same wish. Only when nothing fits, give it a new key "NW1", "NW2"... and put it in new_wishes. Several messages about the same new idea share one new key. New wishes: title in plain words (under 70 characters) naming what players want, what = one short line saying what players want, area = one of ${AREAS.join(", ")}. A message asking for two unrelated things goes to the wish it mostly asks for.

Voices entries are bug write ups already on the public board (written from the same forms, Discord or Reddit). For each, give the list item ("#n") or new key ("Nn") it describes, or null if it is not a bug. A Voices entry about a problem no message or list item covers may open a new item.

Never mark anything fixed. Write plainly with no dashes as separators. Call record_decisions once, covering every message and every Voices entry.`;

const TOOL: Anthropic.Tool = {
  name: "record_decisions",
  description: "Record the decision for every player message and Voices entry, plus any new list items.",
  input_schema: {
    type: "object",
    properties: {
      messages: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ref: { type: "string", description: "Message ref, like R3." },
            kind: { type: "string", enum: ["bug", "wish", "praise", "other"] },
            item: { type: ["string", "null"], description: "For bugs: list item like #7 or new key like N1. For wishes: wish like W4 or new key like NW1. Else null." },
          },
          required: ["ref", "kind", "item"],
        },
      },
      voices: {
        type: "array",
        items: {
          type: "object",
          properties: { ref: { type: "string", description: "Voices ref, like V2." }, item: { type: ["string", "null"] } },
          required: ["ref", "item"],
        },
      },
      new_items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string" }, title: { type: "string" }, why: { type: "string" },
            level: { type: "string", enum: [...LEVELS] },
          },
          required: ["key", "title", "why", "level"],
        },
      },
      new_wishes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string" }, title: { type: "string" }, what: { type: "string" },
            area: { type: "string", enum: [...AREAS] },
          },
          required: ["key", "title", "what", "area"],
        },
      },
    },
    required: ["messages", "voices", "new_items", "new_wishes"],
  },
};

type Decisions = {
  messages?: { ref: string; kind: string; item: string | null }[];
  voices?: { ref: string; item: string | null }[];
  new_items?: { key: string; title: string; why: string; level: string }[];
  new_wishes?: NewWishDef[];
};

// Sonnet 5.5 list prices, USD per million tokens (cache reads at $0.20).
const PRICE = { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 };

async function decide(board: StoredBug[], wishes: WishBoard, reports: Report[], voices: VoicesEntry[]) {
  const list = board.map((b) => {
    const said = b.quotes.slice(0, 2).map((q) => q.text.replace(/\s+/g, " ").slice(0, 160)).join(" / ");
    return `#${b.rank} [${b.level}] ${b.title}. ${b.why.slice(0, 200)}${said ? ` Players said: ${said}` : ""}`;
  }).join("\n");
  const msgs = reports.map((r) => `${r.ref} (${r.at.slice(0, 10)}, ${r.source}, ${r.hint}): ${r.text.replace(/\s+/g, " ").slice(0, 900)}`).join("\n");
  const vs = voices.map((v) => `${v.ref}: ${v.title}. ${v.detail.replace(/\s+/g, " ").slice(0, 400)}`).join("\n");
  const res = await client.beta.messages.create(
    {
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [TOOL as Anthropic.Beta.BetaTool],
      // This model only allows auto tool choice; the instruction asks for the one call.
      tool_choice: { type: "auto" },
      messages: [{
        role: "user",
        content: `<bug_list>\n${list || "empty"}\n</bug_list>\n\n<wish_list>\n${wishPrompt(wishes.wishes) || "empty"}\n</wish_list>\n\n<player_messages>\n${msgs || "none"}\n</player_messages>\n\n<voices_entries>\n${vs || "none"}\n</voices_entries>\n\nCall record_decisions once.`,
      }],
    },
    { timeout: 150_000 },
  );
  const u = res.usage;
  const inTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const cost = ((u.input_tokens ?? 0) * PRICE.in + (u.output_tokens ?? 0) * PRICE.out + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite) / 1e6;
  if (res.stop_reason === "refusal") throw new Error("Claude declined this batch");
  const use = res.content.find((c) => c.type === "tool_use");
  if (!use || use.type !== "tool_use") throw new Error(`no decisions (stop: ${res.stop_reason})`);
  return { d: use.input as Decisions, inTokens, outTokens: u.output_tokens ?? 0, cost, model: res.model };
}

/** Dates for items written before dates were kept: from their quotes, else the Voices entry, else the list's start. */
async function backfillDates(b: StoredBoard) {
  const missing = b.bugs.filter((x) => !x.firstReportedAt || !x.lastReportedAt);
  if (!missing.length) return;
  const ids = missing.map((x) => x.voicesId).filter((x): x is string => !!x);
  const vi = ids.length ? await rest<{ id: string; created_at: string }[]>(`voices_items?select=id,created_at&id=in.(${ids.map((i) => `"${i}"`).join(",")})`).catch(() => []) : [];
  const made = new Map(vi.map((v) => [v.id, v.created_at]));
  for (const x of missing) {
    const ats = x.quotes.map((q) => q.at).filter((a): a is string => !!a && !isNaN(Date.parse(a))).sort();
    const fallback = (x.voicesId && made.get(x.voicesId)) || b.since || START;
    x.firstReportedAt ??= new Date(ats[0] ?? fallback).toISOString();
    x.lastReportedAt ??= new Date(ats[ats.length - 1] ?? fallback).toISOString();
  }
}

function rerank(bugs: StoredBug[]) {
  // Keep the owner's order within a level; new items go last in their level.
  bugs.sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.rank - b.rank);
  bugs.forEach((x, i) => (x.rank = i + 1));
}

export type RefreshResult = { ok: true; log: RunLog } | { ok: false; busy?: boolean; error: string };

/** One refresh run. Safe to call from the cron and the button; a second call while one runs is refused. */
export async function refreshBoard(): Promise<RefreshResult> {
  type Cursor = { at: string; running?: string | null };
  const cur = (await getSetting<Cursor>(cursorKey())) ?? { at: START };
  if (cur.running && Date.now() - Date.parse(cur.running) < STALE_LOCK_MS) return { ok: false, busy: true, error: "A refresh is already running." };
  await putSetting(cursorKey(), { ...cur, running: new Date().toISOString() });

  const log: RunLog = { at: new Date().toISOString(), reports: 0, bugs: 0, added: 0, merged: 0, wishes: 0, wishesAdded: 0, wishesMerged: 0, linked: 0, inTokens: 0, outTokens: 0, costUsd: 0, model: MODEL, more: false };
  let cursor = cur.at || START;
  let board: StoredBoard | null = null;
  try {
    board = (await loadBoard()) ?? { bugs: [] };
    const wishes = await loadWishes();
    await backfillDates(board);
    const { reports: all, voices: allV } = await fetchSince(cursor);

    // Already counted: the message is in an item's refs, or its words are already quoted (hand written items).
    const allQuotes = [...board.bugs.flatMap((b) => b.quotes), ...wishes.wishes.flatMap((w) => w.quotes)];
    const quoted = allQuotes.map((q) => norm(q.text));
    const counted = new Set([...board.bugs.flatMap((b) => b.refs ?? []), ...wishes.wishes.flatMap((w) => w.refs ?? []), ...allQuotes.map((q) => q.ref).filter((x): x is string => !!x)]);
    const fresh = all.filter((r) => {
      if (counted.has(r.id)) return false;
      const n = norm(r.text).slice(0, 80);
      return !(n.length >= 12 && quoted.some((q) => q.includes(n)));
    });
    const linkedIds = new Set([...board.bugs.map((b) => b.voicesId), ...wishes.wishes.flatMap((w) => w.voicesIds ?? [])].filter(Boolean) as string[]);
    const freshV = allV.filter((v) => !linkedIds.has(v.id));

    // One timeline, oldest first, cut into batches. A cut never splits rows with the same time.
    type Item = { at: string; r?: Omit<Report, "ref">; v?: Omit<VoicesEntry, "ref"> };
    const items: Item[] = [...fresh.map((r) => ({ at: r.at, r })), ...freshV.map((v) => ({ at: v.at, v }))].sort((a, b) => a.at.localeCompare(b.at));
    // Rows skipped above still move the cursor.
    const newest = [...all.map((r) => r.at), ...allV.map((v) => v.at)].sort().pop();

    let i = 0, batches = 0;
    while (i < items.length && batches < MAX_BATCHES) {
      let j = Math.min(i + BATCH, items.length);
      while (j < items.length && items[j].at === items[j - 1].at) j++;
      const slice = items.slice(i, j);
      const reports: Report[] = slice.filter((x) => x.r).map((x, k) => ({ ...x.r!, ref: `R${k + 1}` }));
      const voices: VoicesEntry[] = slice.filter((x) => x.v).map((x, k) => ({ ...x.v!, ref: `V${k + 1}` }));
      const out = await decide(board.bugs, wishes, reports, voices);
      log.inTokens += out.inTokens; log.outTokens += out.outTokens; log.costUsd += out.cost; log.model = out.model;
      apply(board, wishes, out.d, reports, voices, log);
      cursor = slice[slice.length - 1].at;
      i = j; batches++;
      // Save after every batch so a timeout later keeps the work done.
      board.refreshedAt = new Date().toISOString();
      board.lastRun = { ...log, costUsd: Math.round(log.costUsd * 10000) / 10000 };
      await putSetting(boardKey(), board);
      await saveWishes(wishes);
      await putSetting(cursorKey(), { at: cursor, running: new Date().toISOString() });
    }
    log.more = i < items.length;
    if (!log.more && newest && newest > cursor) cursor = newest;
    board.refreshedAt = new Date().toISOString();
    board.updatedAt = board.refreshedAt;
    board.lastRun = { ...log, costUsd: Math.round(log.costUsd * 10000) / 10000 };
    await putSetting(boardKey(), board);
    wishes.updatedAt = board.refreshedAt;
    wishes.lastRun = { at: log.at, wishes: log.wishes, added: log.wishesAdded, merged: log.wishesMerged };
    await saveWishes(wishes);
    await putSetting(cursorKey(), { at: cursor, running: null });
    console.log("[player bugs refresh]", JSON.stringify(board.lastRun));
    return { ok: true, log: board.lastRun };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 200);
    console.error("[player bugs refresh]", msg);
    await putSetting(cursorKey(), { at: cursor, running: null }).catch(() => {});
    return { ok: false, error: msg };
  }
}

function apply(board: StoredBoard, wishes: WishBoard, d: Decisions, reports: Report[], voices: VoicesEntry[], log: RunLog) {
  const toWish = makeWishApplier(wishes, d.new_wishes ?? []);
  const byRank = new Map(board.bugs.map((b) => [`#${b.rank}`, b]));
  const created = new Map<string, StoredBug>();
  const newDefs = new Map((d.new_items ?? []).map((n) => [String(n.key).trim(), n]));
  let nextRank = board.bugs.reduce((m, b) => Math.max(m, b.rank), 0) + 1;
  const usedVoices = new Set(board.bugs.map((b) => b.voicesId).filter(Boolean) as string[]);

  // Resolve "#7" or "N1"; a new key becomes a list item the first time it is used.
  const target = (key: string | null | undefined, at: string): { bug: StoredBug; isNew: boolean } | null => {
    const k = String(key ?? "").trim();
    if (!k) return null;
    if (byRank.has(k)) return { bug: byRank.get(k)!, isNew: false };
    if (created.has(k)) return { bug: created.get(k)!, isNew: false };
    const def = newDefs.get(k);
    if (!def) return null;
    const level = (LEVELS as readonly string[]).includes(def.level) ? (def.level as Level) : "medium";
    const bug: StoredBug = { rank: nextRank++, level, title: clean(def.title, 90), why: clean(def.why, 300), voicesId: null, players: 0, cause: null, quotes: [], firstReportedAt: at, lastReportedAt: at, refs: [], who: [] };
    created.set(k, bug);
    board.bugs.push(bug);
    log.added++;
    return { bug, isNew: true };
  };
  const touch = (b: StoredBug, at: string) => {
    if (!b.firstReportedAt || at < b.firstReportedAt) b.firstReportedAt = at;
    if (!b.lastReportedAt || at > b.lastReportedAt) b.lastReportedAt = at;
  };

  const repByRef = new Map(reports.map((r) => [r.ref, r]));
  for (const m of d.messages ?? []) {
    const r = repByRef.get(m.ref);
    if (!r) continue;
    repByRef.delete(m.ref);
    if (m.kind === "wish") {
      const got = toWish(m.item, r);
      if (got) { log.wishes++; if (got === "added") log.wishesAdded++; else log.wishesMerged++; }
      continue;
    }
    if (m.kind !== "bug") continue;
    const t = target(m.item, r.at);
    if (!t) continue;
    const b = t.bug;
    log.bugs++;
    if (!t.isNew && !created.has(String(m.item).trim())) log.merged++;
    b.refs = [...(b.refs ?? []), r.id];
    const who = r.who ? hash(r.who) : null;
    if (!who || !(b.who ?? []).includes(who)) b.players += 1;
    if (who) b.who = [...new Set([...(b.who ?? []), who])];
    // The player's message exactly as sent: never trimmed or reworded.
    b.quotes.push({ text: r.text, source: r.source, at: r.at, player: r.player, shots: r.shots, ref: r.id, ...(r.link ? { link: r.link } : {}) });
    touch(b, r.at);
  }
  log.reports += reports.length;

  // Voices entries: link the Voices item (so the check circle works) or open an item no message covered.
  const vByRef = new Map(voices.map((v) => [v.ref, v]));
  for (const x of d.voices ?? []) {
    const v = vByRef.get(x.ref);
    if (!v || !x.item || usedVoices.has(v.id)) continue;
    const t = target(x.item, v.at);
    if (!t) continue;
    const b = t.bug;
    if (b.voicesId) continue;
    b.voicesId = v.id;
    usedVoices.add(v.id);
    log.linked++;
    if (b.players === 0) {
      // Only a Voices write up (from Discord or Reddit): count it as one player. Its text is our
      // summary, not the player's words, so it is not kept as a quote.
      b.players = 1;
      touch(b, v.at);
    }
  }
  // A new key nothing ended up pointing at would be an empty item: drop it.
  board.bugs = board.bugs.filter((b) => b.players > 0 || b.quotes.length > 0 || ![...created.values()].includes(b));
  log.added = [...created.values()].filter((b) => board.bugs.includes(b)).length + (log.added - created.size);
  rerank(board.bugs);
}
