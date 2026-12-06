"use client";
import { useCallback, useEffect, useState } from "react";
import type { PlayerBoard, PlayerBug } from "@/app/api/testers/player-bugs/route";
import { call, SignedOut } from "./api";
import { Icon } from "./ui";

const LEVELS: { key: PlayerBug["level"]; label: string; note: string }[] = [
  { key: "critical", label: "Critical", note: "Breaks the game" },
  { key: "high", label: "High", note: "Blocks a feature" },
  { key: "medium", label: "Medium", note: "Wrong but playable" },
  { key: "low", label: "Low", note: "Small or unclear" },
];
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const when = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
const LEVEL_LABEL = Object.fromEntries(LEVELS.map((l) => [l.key, l.label])) as Record<PlayerBug["level"], string>;

type Sort = "critical" | "newest" | "oldest";
const SORTS: { key: Sort; label: string }[] = [
  { key: "critical", label: "Most critical" },
  { key: "newest", label: "Newest first" },
  { key: "oldest", label: "Oldest first" },
];
const SORT_KEY = "th_pb_sort";
const ARCH_KEY = "th_pb_archive";
const LEVEL_ORDER = Object.fromEntries(LEVELS.map((l, i) => [l.key, i])) as Record<PlayerBug["level"], number>;
const t = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);

/** Owner only. Bugs real players reported in the live game, refreshed daily. Kept apart from tester reports. */
export default function PlayerBugs({ onSignedOut, toast }: { onSignedOut: () => void; toast: (m: string) => void }) {
  const [board, setBoard] = useState<PlayerBoard | null | undefined>(undefined);
  // This tab only renders after sign in, in the browser, so the saved choice is read on first render.
  const [sort, setSort] = useState<Sort>(() => {
    try { const v = typeof window === "undefined" ? null : localStorage.getItem(SORT_KEY); return v === "newest" || v === "oldest" ? v : "critical"; } catch { return "critical"; }
  });
  const [archOpen, setArchOpen] = useState(() => {
    try { return typeof window !== "undefined" && localStorage.getItem(ARCH_KEY) === "1"; } catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const toggleArch = () => { const next = !archOpen; setArchOpen(next); try { localStorage.setItem(ARCH_KEY, next ? "1" : "0"); } catch { /* private mode */ } };
  const pick = (s: Sort) => { setSort(s); try { localStorage.setItem(SORT_KEY, s); } catch { /* private mode */ } };
  const load = useCallback(async () => {
    try { setBoard((await call<{ board: PlayerBoard | null }>("player-bugs")).board); }
    catch (e) { if (e instanceof SignedOut) onSignedOut(); else { toast((e as Error).message); setBoard((b) => b ?? null); } }
  }, [onSignedOut, toast]);
  useEffect(() => { load(); }, [load]);

  async function mark(b: PlayerBug) {
    if (!b.voicesId) return;
    const next = b.status === "shipped" ? "open" : "shipped";
    const set = (s: PlayerBug["status"]) => setBoard((x) => x && { ...x, bugs: x.bugs.map((y) => (y.rank === b.rank ? { ...y, status: s } : y)) });
    set(next);
    try { await call("player-bugs", { body: { voicesId: b.voicesId, status: next } }); toast(next === "shipped" ? "Marked fixed. Voices updated too." : "Reopened"); }
    catch (e) { set(b.status); if (e instanceof SignedOut) onSignedOut(); else toast((e as Error).message); }
  }

  async function refresh() {
    setBusy(true);
    try {
      const r = await call<{ log: { reports: number; added: number; merged: number; more: boolean } }>("player-bugs/refresh", { body: {} });
      const l = r.log;
      toast(l.reports === 0 ? "No new player reports." : `${l.reports} new ${l.reports === 1 ? "report" : "reports"}: ${l.added} new ${l.added === 1 ? "bug" : "bugs"}, ${l.merged} added to known bugs${l.more ? ". More waiting, refresh again." : "."}`);
      await load();
    } catch (e) { if (e instanceof SignedOut) onSignedOut(); else toast((e as Error).message); }
    finally { setBusy(false); }
  }

  const fixed = board ? board.bugs.filter((b) => b.status === "shipped").length : 0;
  const run = board?.lastRun;
  const stamp = board?.refreshedAt ?? board?.updatedAt;
  // Checked off bugs leave the main list for the Archive at the bottom, in the same sort.
  const order = (a: PlayerBug, b: PlayerBug) =>
    sort === "newest" ? t(b.lastReportedAt) - t(a.lastReportedAt) || a.rank - b.rank
    : sort === "oldest" ? t(a.firstReportedAt) - t(b.firstReportedAt) || a.rank - b.rank
    : LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || a.rank - b.rank;
  const open = board ? board.bugs.filter((b) => b.status !== "shipped") : [];
  const archived = board ? board.bugs.filter((b) => b.status === "shipped").sort(order) : [];
  const flat = sort !== "critical" ? [...open].sort(order) : null;
  return (
    <>
      <div className="th-sechead">
        <div>
          <div className="th-eye">Team only</div>
          <h1 className="th-h1">Players reported bugs</h1>
          <p>{board ? `From players in the live game, refreshed ${day(stamp ?? new Date().toISOString())}. ${fixed} of ${board.bugs.length} fixed. Testers can't see this tab.` : "From players in the live game. Testers can't see this tab."}</p>
          {stamp && <p className="th-pb-run">Last refreshed {when(stamp)}{run ? ` · ${run.reports} new ${run.reports === 1 ? "report" : "reports"}` : ""}</p>}
        </div>
        <div className="th-pb-tools">
          <button type="button" className="th-btn sm th-pb-refresh" onClick={refresh} disabled={busy} aria-busy={busy}>
            <Icon n="refresh" />{busy ? "Refreshing" : "Refresh now"}
          </button>
        </div>
      </div>
      {board && board.bugs.length > 0 && (
        <div className="th-seg th-pb-sort" role="group" aria-label="Sort">
          {SORTS.map((o) => <button key={o.key} type="button" aria-pressed={sort === o.key} onClick={() => pick(o.key)}>{o.label}</button>)}
        </div>
      )}
      {board === undefined ? (
        <div className="th-list"><div className="th-skel" /><div className="th-skel" /><div className="th-skel" /></div>
      ) : !board || board.bugs.length === 0 ? (
        <div className="th-empty">No player reports yet.</div>
      ) : (
        <>
          {open.length === 0 ? (
            <div className="th-empty th-pb-allfixed">Every reported bug is checked off.</div>
          ) : flat ? (
            <div className="th-list th-pb-flat">{flat.map((b) => <Row key={b.rank} b={b} dated={sort} onMark={() => mark(b)} />)}</div>
          ) : (
            LEVELS.map((L) => {
              const group = open.filter((b) => b.level === L.key);
              if (!group.length) return null;
              return (
                <section key={L.key} className={`th-pb-lvl lv-${L.key}`}>
                  <h2><span>{L.label}</span>{L.note}<b>{group.length}</b></h2>
                  <div className="th-list">{group.map((b) => <Row key={b.rank} b={b} onMark={() => mark(b)} />)}</div>
                </section>
              );
            })
          )}
          {archived.length > 0 && (
            <section className="th-pb-lvl th-pb-arch">
              <h2>
                <button type="button" className="th-pb-archbtn" aria-expanded={archOpen} onClick={toggleArch}>
                  <span>Archive</span>· {archived.length} fixed<Icon n="chev" className="th-ico th-pb-chev" />
                </button>
              </h2>
              {archOpen && <div className="th-list">{archived.map((b) => <Row key={b.rank} b={b} dated={sort} onMark={() => mark(b)} />)}</div>}
            </section>
          )}
        </>
      )}
    </>
  );
}

function Row({ b, onMark, dated }: { b: PlayerBug; onMark: () => void; dated?: Sort }) {
  const [open, setOpen] = useState(false);
  const done = b.status === "shipped";
  const date = dated === "newest" ? b.lastReportedAt : dated === "oldest" ? b.firstReportedAt : undefined;
  return (
    <article className={`th-card th-pb lv-${b.level}${done ? " done" : ""}`}>
      <div className="th-pb-top">
        <span className="th-pb-rank">{b.rank}</span>
        <div className="th-pb-main">
          <h3>{b.title}</h3>
          {b.why && <p>{b.why}</p>}
          {b.cause && <p className="th-pb-cause">{b.cause}</p>}
          <div className="th-meta">
            {dated && <><span className="th-pb-lv">{LEVEL_LABEL[b.level]}</span><i className="dot" /></>}
            {date && <><span>{dated === "newest" ? "Last reported" : "First reported"} {day(date)}</span><i className="dot" /></>}
            {b.players === 1 ? <span>1 report</span> : <span className="th-dupe-tag">{b.players === 2 ? "Mentioned twice" : `Mentioned ${b.players} times`}</span>}
            {!!b.testers?.length && <><i className="dot" /><span className="th-dupe-tag" title={b.testers.map((t) => `#${t.id} ${t.title}`).join("\n")}>Testers too: {b.testers.map((t) => `#${t.id}`).join(", ")}</span></>}
            {done && <><i className="dot" /><span className="th-pb-fixed">Fixed</span></>}
            {!b.voicesId && <><i className="dot" /><span>Not on Voices</span></>}
          </div>
        </div>
        {b.voicesId && (
          <button type="button" className={`th-pb-check${done ? " on" : ""}`} aria-pressed={done} aria-label={done ? "Reopen" : "Mark fixed"} title={done ? "Reopen" : "Mark fixed"} onClick={onMark}>
            <Icon n="check" />
          </button>
        )}
      </div>
      {b.quotes.length > 0 && (
        <>
          <button type="button" className="th-pb-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide player words" : `Player words (${b.quotes.length})`}
          </button>
          {open && b.quotes.map((q, i) => (
            <blockquote key={i} className="th-pb-q">{q.text}<span>{q.source}{q.at ? `, ${day(q.at)}` : ""}</span></blockquote>
          ))}
        </>
      )}
    </article>
  );
}
