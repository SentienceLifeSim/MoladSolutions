"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { PlayerWish, PlayerWishBoard } from "@/app/api/testers/player-wishes/route";
import { call, SignedOut } from "./api";
import { Icon } from "./ui";
import { day, when, t, PlayersHead, Quotes } from "./playersParts";

// Owner only (2026-12-05): wishes and suggestions from players in the live game, in their own words.
// Kept by the same daily refresh as the bug list. Done and Not doing wishes go to the Archive.
type Sort = "wanted" | "newest" | "oldest";
const SORTS: { key: Sort; label: string }[] = [
  { key: "wanted", label: "Most wanted" },
  { key: "newest", label: "Newest first" },
  { key: "oldest", label: "Oldest first" },
];
const STATUS: { key: PlayerWish["status"]; label: string }[] = [
  { key: "open", label: "Open" }, { key: "planned", label: "Planned" }, { key: "done", label: "Done" }, { key: "no", label: "Not doing" },
];
const SORT_KEY = "th_pw_sort";
const ARCH_KEY = "th_pw_archive";
const archived = (w: PlayerWish) => w.status === "done" || w.status === "no";

export default function PlayerWishes({ onSignedOut, toast, tools, tabs, tick }: { onSignedOut: () => void; toast: (m: string) => void; tools: ReactNode; tabs: ReactNode; tick: number }) {
  const [board, setBoard] = useState<PlayerWishBoard | null | undefined>(undefined);
  const [sort, setSort] = useState<Sort>(() => {
    try { const v = localStorage.getItem(SORT_KEY); return v === "newest" || v === "oldest" ? v : "wanted"; } catch { return "wanted"; }
  });
  const [archOpen, setArchOpen] = useState(() => { try { return localStorage.getItem(ARCH_KEY) === "1"; } catch { return false; } });
  const pick = (s: Sort) => { setSort(s); try { localStorage.setItem(SORT_KEY, s); } catch { /* private mode */ } };
  const toggleArch = () => { const n = !archOpen; setArchOpen(n); try { localStorage.setItem(ARCH_KEY, n ? "1" : "0"); } catch { /* private mode */ } };

  const load = useCallback(async () => {
    try { setBoard((await call<{ board: PlayerWishBoard | null }>("player-wishes")).board); }
    catch (e) { if (e instanceof SignedOut) onSignedOut(); else { toast((e as Error).message); setBoard((b) => b ?? null); } }
  }, [onSignedOut, toast]);
  useEffect(() => { load(); }, [load, tick]);

  async function setStatus(w: PlayerWish, s: PlayerWish["status"]) {
    const set = (v: PlayerWish["status"]) => setBoard((x) => x && { ...x, wishes: x.wishes.map((y) => (y.id === w.id ? { ...y, status: v } : y)) });
    set(s);
    try { await call("player-wishes", { body: { id: w.id, status: s } }); toast(`Marked ${STATUS.find((x) => x.key === s)?.label ?? s}`); }
    catch (e) { set(w.status); if (e instanceof SignedOut) onSignedOut(); else toast((e as Error).message); }
  }

  const order = (a: PlayerWish, b: PlayerWish) =>
    sort === "newest" ? t(b.lastAt) - t(a.lastAt)
    : sort === "oldest" ? t(a.firstAt) - t(b.firstAt)
    : b.players - a.players || t(b.lastAt) - t(a.lastAt);
  const all = board?.wishes ?? [];
  const open = all.filter((w) => !archived(w)).sort(order);
  const arch = all.filter(archived).sort(order);
  const stamp = board?.updatedAt;
  return (
    <>
      <PlayersHead title="Players Wishes" tools={tools} tabs={tabs} lines={<>
        <p>{board ? `Ideas from players in the live game, refreshed ${day(stamp ?? new Date().toISOString())}. ${all.length} ${all.length === 1 ? "wish" : "wishes"}.` : "Ideas from players in the live game."}</p>
        {stamp && <p className="th-pb-run">Last refreshed {when(stamp)}</p>}
      </>} />
      {all.length > 0 && (
        <div className="th-seg th-pb-sort" role="group" aria-label="Sort">
          {SORTS.map((o) => <button key={o.key} type="button" aria-pressed={sort === o.key} onClick={() => pick(o.key)}>{o.label}</button>)}
        </div>
      )}
      {board === undefined ? (
        <div className="th-list"><div className="th-skel" /><div className="th-skel" /><div className="th-skel" /></div>
      ) : all.length === 0 ? (
        <div className="th-empty">No player wishes yet.</div>
      ) : (
        <>
          {open.length === 0
            ? <div className="th-empty th-pb-allfixed">Every wish is done or set aside.</div>
            : <div className="th-list th-pb-flat">{open.map((w) => <WishCard key={w.id} w={w} sort={sort} onStatus={(s) => setStatus(w, s)} />)}</div>}
          {arch.length > 0 && (
            <section className="th-pb-lvl th-pb-arch">
              <h2>
                <button type="button" className="th-pb-archbtn" aria-expanded={archOpen} onClick={toggleArch}>
                  <span>Archive</span>· {arch.length} done or not doing<Icon n="chev" className="th-ico th-pb-chev" />
                </button>
              </h2>
              {archOpen && <div className="th-list">{arch.map((w) => <WishCard key={w.id} w={w} sort={sort} onStatus={(s) => setStatus(w, s)} />)}</div>}
            </section>
          )}
        </>
      )}
    </>
  );
}

function WishCard({ w, sort, onStatus }: { w: PlayerWish; sort: Sort; onStatus: (s: PlayerWish["status"]) => void }) {
  const dates = w.firstAt.slice(0, 10) === w.lastAt.slice(0, 10) ? `Asked ${day(w.firstAt)}` : sort === "oldest" ? `First asked ${day(w.firstAt)}, last ${day(w.lastAt)}` : `Last asked ${day(w.lastAt)}, first ${day(w.firstAt)}`;
  return (
    <article className={`th-card th-pb th-pw st-${w.status}${archived(w) ? " done" : ""}`}>
      <div className="th-pb-top">
        <div className="th-pb-main">
          <h3>{w.title}</h3>
          <div className="th-meta">
            <span className="th-pw-area">{w.area}</span><i className="dot" />
            {w.players === 1 ? <span>Wanted by 1 player</span> : <span className="th-dupe-tag">Wanted by {w.players} players</span>}
            <i className="dot" /><span>{dates}</span>
          </div>
        </div>
        <label className="th-pw-st">
          <select aria-label="Status" value={w.status} onChange={(e) => onStatus(e.target.value as PlayerWish["status"])}>
            {STATUS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <Quotes quotes={w.quotes} />
    </article>
  );
}
