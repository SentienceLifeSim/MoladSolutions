"use client";
import { useState, type ReactNode } from "react";
import type { Quote } from "@/lib/testers/boardUtil";

// Pieces shared by the owner's Players reported bugs and Players Wishes views.
export const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
export const when = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
export const t = (iso?: string | null) => (iso ? Date.parse(iso) || 0 : 0);

/** Page header: eyebrow, title, summary lines and the tools on the right; the view tabs sit right under it. */
export function PlayersHead({ title, lines, tools, tabs }: { title: string; lines: ReactNode; tools: ReactNode; tabs: ReactNode }) {
  return (
    <>
      <div className="th-sechead">
        <div>
          <div className="th-eye">Team only</div>
          <h1 className="th-h1">{title}</h1>
          {lines}
        </div>
        <div className="th-pb-tools">{tools}</div>
      </div>
      {tabs}
    </>
  );
}

const SHOWN = 3;
const isVideo = (u: string) => /\.(mp4|mov|m4v|webm)(\?|$)/i.test(u);

/**
 * The players' own messages, word for word, newest first (owner 2026-12-05: "the ACTUAL feedback, in
 * the users' words"). The first three are open; a toggle shows the rest. Each shows who, when, where
 * from and any screenshot they attached.
 */
export function Quotes({ quotes }: { quotes: Quote[] }) {
  const [all, setAll] = useState(false);
  if (!quotes.length) return <p className="th-pq-none">Original message not found</p>;
  const sorted = [...quotes].sort((a, b) => t(b.at) - t(a.at));
  const list = all ? sorted : sorted.slice(0, SHOWN);
  return (
    <div className="th-pq-list">
      {list.map((q, i) => (
        <blockquote key={q.ref ?? i} className="th-pq">
          <div className="th-pq-text">{q.text}</div>
          {!!q.shots?.length && (
            <div className="th-pq-shots">
              {q.shots.map((u) => (
                <a key={u} href={u} target="_blank" rel="noreferrer" aria-label="Open the player's screenshot">
                  {isVideo(u) ? <span>Video</span> : <img src={u} alt="Player's screenshot" loading="lazy" />}
                </a>
              ))}
            </div>
          )}
          <footer>
            {[q.player || "Unnamed player", q.at ? day(q.at) : null, q.source].filter(Boolean).join(" · ")}
            {q.link && <> · <a href={q.link} target="_blank" rel="noreferrer">Open in Discord</a></>}
          </footer>
        </blockquote>
      ))}
      {sorted.length > SHOWN && (
        <button type="button" className="th-pq-all" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${sorted.length}`}
        </button>
      )}
    </div>
  );
}
