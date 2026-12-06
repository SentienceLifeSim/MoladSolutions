// Server only: the #suggestions channel of the Sentience Discord server (owner 2026-12-05), and no other
// channel. Read only, with the Sentience bot (DISCORD_BOT_TOKEN, DISCORD_SUGGESTIONS_CHANNEL_ID). Its
// messages join the daily sorting like the feedback forms: wishes to Players Wishes, real bugs to the
// bug list, each stored word for word with the player's Discord name and a link back to the message.
// The server owner's own replies and bots are skipped. Never posts anything.
const API = "https://discord.com/api/v10";
const DISCORD_EPOCH = BigInt(1420070400000);

type DMessage = {
  id: string; channel_id: string; timestamp: string; content: string; type: number;
  author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  member?: { nick?: string | null };
  attachments?: { url: string; content_type?: string; filename?: string }[];
  referenced_message?: { content?: string; author?: { global_name?: string | null; username?: string } } | null;
};
export type DiscordMsg = { id: string; at: string; text: string; source: string; player: string | null; shots: string[]; who: string; link: string; hint: string };

async function get<T>(path: string): Promise<T> {
  const token = (process.env.DISCORD_BOT_TOKEN ?? "").trim();
  for (let tries = 0; ; tries++) {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bot ${token}`, "User-Agent": "DiscordBot (https://sublimelabs.tech, 1)" }, cache: "no-store" });
    if (res.status === 429 && tries < 3) {
      const wait = Number((await res.json().catch(() => ({})) as { retry_after?: number }).retry_after ?? 1);
      await new Promise((r) => setTimeout(r, Math.min(5, wait) * 1000 + 100));
      continue;
    }
    if (!res.ok) throw new Error(`discord ${res.status}`);
    return (await res.json()) as T;
  }
}

const snowflakeAt = (iso: string) => ((BigInt(Date.parse(iso)) - DISCORD_EPOCH) << BigInt(22)).toString();
/** Only a role or user ping, no words. */
const emptyPing = (s: string) => !s.replace(/<[@#][&!]?\d+>/g, "").trim();

/** Player messages in #suggestions after the given time, oldest first. Empty when the bot is not set up. */
export async function fetchDiscordSince(sinceIso: string): Promise<DiscordMsg[]> {
  const channel = (process.env.DISCORD_SUGGESTIONS_CHANNEL_ID ?? "").trim();
  if (!channel || !process.env.DISCORD_BOT_TOKEN) return [];
  const ch = await get<{ guild_id: string }>(`/channels/${channel}`);
  const guild = await get<{ owner_id: string }>(`/guilds/${ch.guild_id}`);
  const out: DMessage[] = [];
  let after = snowflakeAt(sinceIso);
  for (let page = 0; page < 20; page++) {
    const batch = await get<DMessage[]>(`/channels/${channel}/messages?limit=100&after=${after}`);
    if (!batch.length) break;
    out.push(...batch);
    after = batch.reduce((m, x) => (BigInt(x.id) > BigInt(m) ? x.id : m), after);
    if (batch.length < 100) break;
  }
  out.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  return out
    .filter((m) => !m.author.bot && m.author.id !== guild.owner_id && (m.type === 0 || m.type === 19))
    .filter((m) => !emptyPing(m.content) || (m.attachments ?? []).length > 0)
    .map((m) => {
      const r = m.referenced_message;
      const replyTo = r?.content ? ` Reply to ${r.author?.global_name || r.author?.username || "someone"}: "${r.content.replace(/\s+/g, " ").slice(0, 200)}"` : "";
      return {
        id: `dc:${m.id}`,
        at: new Date(m.timestamp).toISOString(),
        // The player's message exactly as posted.
        text: m.content,
        source: "Discord #suggestions",
        player: m.member?.nick || m.author.global_name || m.author.username,
        shots: (m.attachments ?? []).filter((a) => (a.content_type ?? "").startsWith("image/") || /\.(png|jpe?g|gif|webp|heic)(\?|$)/i.test(a.url)).map((a) => a.url),
        who: `discord:${m.author.id}`,
        link: `https://discord.com/channels/${ch.guild_id}/${m.channel_id}/${m.id}`,
        hint: `Discord #suggestions${replyTo}`,
      };
    });
}
