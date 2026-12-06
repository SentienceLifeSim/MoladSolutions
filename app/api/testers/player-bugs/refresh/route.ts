import { who, json, denied } from "@/lib/testers/session";
import { refreshBoard } from "@/lib/testers/playerBugs";

// Refreshes the Players reported bugs list from new player feedback.
// GET: Vercel Cron, daily at 13:00 UTC (7 AM Chicago in winter), with CRON_SECRET.
// POST: the owner's Refresh now button.
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "unauthorized" }, { status: 401 });
  const out = await refreshBoard();
  return Response.json(out, { status: out.ok ? 200 : out.busy ? 409 : 500, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const w = await who(req);
  if (!w) return denied();
  if (w.role !== "owner") return json({ error: "Only the team can see this." }, 403);
  const out = await refreshBoard();
  if (!out.ok) return json({ error: out.busy ? "A refresh is already running. Try again in a minute." : "Couldn't refresh. Try again." }, out.busy ? 409 : 500);
  return json(out);
}
