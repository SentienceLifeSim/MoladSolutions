import { who, json, denied } from "@/lib/testers/session";
import { loadWishes, setWishStatus, WISH_STATUSES, type StoredWish, type WishStatus } from "@/lib/testers/playerWishes";

// Owner only: wishes and suggestions from players in the live game (the Players Wishes tab).
// Kept by the same daily refresh as the bug list (lib/testers/playerBugs.ts). The owner sets each
// wish's status here: open, planned, done or not doing.
export type PlayerWish = Omit<StoredWish, "refs" | "who">;
export type PlayerWishBoard = { updatedAt?: string; wishes: PlayerWish[] };

async function owner(req: Request) {
  const w = await who(req);
  if (!w) return denied();
  if (w.role !== "owner") return json({ error: "Only the team can see this." }, 403);
  return null;
}

export async function GET(req: Request) {
  const no = await owner(req);
  if (no) return no;
  try {
    const b = await loadWishes();
    const board: PlayerWishBoard = { updatedAt: b.updatedAt, wishes: b.wishes.map((full) => { const w = { ...full }; delete w.refs; delete w.who; return w; }) };
    return json({ board });
  } catch {
    return json({ error: "Couldn't load player wishes." }, 500);
  }
}

/** Set a wish's status: open, planned, done or no (not doing). */
export async function POST(req: Request) {
  const no = await owner(req);
  if (no) return no;
  const b = (await req.json().catch(() => null)) as { id?: unknown; status?: unknown } | null;
  const id = typeof b?.id === "string" ? b.id : "";
  if (!/^w-[a-z0-9]{4,40}$/.test(id) || !(WISH_STATUSES as readonly unknown[]).includes(b?.status)) return json({ error: "Bad request." }, 400);
  try {
    if (!(await setWishStatus(id, b!.status as WishStatus))) return json({ error: "That wish is gone." }, 404);
    return json({ ok: true, status: b!.status });
  } catch {
    return json({ error: "Couldn't save. Try again." }, 500);
  }
}
