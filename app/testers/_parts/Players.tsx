"use client";
import { useState } from "react";
import { call, SignedOut } from "./api";
import { Icon } from "./ui";
import PlayerBugs from "./PlayerBugs";
import PlayerWishes from "./PlayerWishes";

// Owner only: the Players tab. Two views (owner 2026-12-05): Players reported bugs and Players Wishes.
// The chosen view is remembered on this device; #wishes in the address opens the wishes view.
type View = "bugs" | "wishes";
const VIEW_KEY = "th_players_view";
const VIEWS: { key: View; label: string }[] = [
  { key: "bugs", label: "Players reported bugs" },
  { key: "wishes", label: "Players Wishes" },
];

export default function Players({ onSignedOut, toast }: { onSignedOut: () => void; toast: (m: string) => void }) {
  // Renders only after sign in, in the browser, so the hash and saved choice are read on first render.
  const [view, setView] = useState<View>(() => {
    try {
      if (location.hash === "#wishes") return "wishes";
      return localStorage.getItem(VIEW_KEY) === "wishes" ? "wishes" : "bugs";
    } catch { return "bugs"; }
  });
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  const pick = (v: View) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
    history.replaceState(null, "", `${location.pathname}${location.search}#${v === "wishes" ? "wishes" : "players"}`);
  };

  // One run refreshes both lists.
  async function refresh() {
    setBusy(true);
    try {
      const r = await call<{ log: { reports: number; added: number; merged: number; wishes: number; wishesAdded: number; more: boolean } }>("player-bugs/refresh", { body: {} });
      const l = r.log;
      const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
      toast(l.reports === 0 ? "No new player messages." : `${s(l.reports, "new message", "new messages")}: ${s(l.added + l.merged, "bug", "bugs")}, ${s(l.wishes ?? 0, "wish", "wishes")}${l.more ? ". More waiting, refresh again." : "."}`);
      setTick((x) => x + 1);
    } catch (e) { if (e instanceof SignedOut) onSignedOut(); else toast((e as Error).message); }
    finally { setBusy(false); }
  }

  const tools = (
    <button type="button" className="th-btn sm th-pb-refresh" onClick={refresh} disabled={busy} aria-busy={busy}>
      <Icon n="refresh" />{busy ? "Refreshing" : "Refresh now"}
    </button>
  );
  const tabs = (
    <div className="th-seg th-pv-tabs" role="group" aria-label="Player lists">
      {VIEWS.map((v) => <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => pick(v.key)}>{v.label}</button>)}
    </div>
  );
  return view === "wishes"
    ? <PlayerWishes onSignedOut={onSignedOut} toast={toast} tools={tools} tabs={tabs} tick={tick} />
    : <PlayerBugs onSignedOut={onSignedOut} toast={toast} tools={tools} tabs={tabs} tick={tick} />;
}
