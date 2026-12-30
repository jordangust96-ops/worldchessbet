import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Detroit", month: "short", day: "numeric", year: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true,
});
function when(value) {
  if (!value) return "Unavailable";
  const ms = Date.parse(/Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + "Z");
  return Number.isFinite(ms) ? time.format(ms) : "Unavailable";
}
const labels = {
  heartbeat:"Connection check", move:"Move", resignation:"Resignation",
  recovered:"Recovered on retry", failed:"Failed", rejected:"Rejected",
  committed:"Recorded", unconfirmed:"Outcome unconfirmed", game_ended:"Game already ended",
  contact_saved_check_failed:"Contact saved, follow-up check failed", reconnected:"Reconnected",
  game_lease_busy:"Another update in progress", contact_changed:"Connection state changed",
  position_changed:"Game state changed", other_conflict:"Other conflict", server_error:"Server error",
  dialog_reported:"App reported confirmation", source_unknown:"Confirmation source unknown",
  contact_restored:"Contact restored", game_inactive:"Game inactive", history_mismatch:"Move history mismatch",
  wrong_turn:"Out of turn", illegal_move:"Illegal move",
};
const label = key => labels[key] || key;
export default function GameReviewPanel({game, matchId}) {
  const [events, setEvents] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const valid = !!game?.id && !!matchId && game.match_id === matchId;
  useEffect(() => {
    if (!valid) return;
    let stopped = false;
    setEvents(null);
    base44.entities.GameReviewEvent.filter({match_id:matchId,game_id:game.id}, "-occurred_at", 201)
      .then(rows => { if (!stopped) setEvents(rows); })
      .catch(() => { if (!stopped) setEvents(false); });
    return () => { stopped = true; };
  }, [valid, matchId, game?.id, refresh]);
  if (!valid) return <p>Matching game record unavailable.</p>;
  let receipt;
  try { receipt = JSON.parse(game.resignation_receipt || "null"); } catch { receipt = null; }
  const verified = receipt && receipt.game_id === game.id && receipt.match_id === matchId &&
    ["white","black"].includes(receipt.side) &&
    receipt.actor_id === (receipt.side === "white" ? game.player1_id : game.player2_id);
  return <div className="space-y-3 text-xs leading-5 text-white/75 break-words">
    <p>{game.end_reason?.replaceAll("_"," ") || game.status} · {game.move_log?.length || 0} half-moves · {when(game.completed_at)}</p>
    {game.end_reason === "resignation" && (verified ?
      <div className="rounded-xl bg-white/5 p-3">
        <strong className="capitalize">{receipt.side} resigned</strong> · {when(receipt.completed_at)}
        <p>{label(receipt.source)}. This identifies the authenticated account. Intent cannot be verified.</p>
        <p className="break-all">Receipt {receipt.request_id}</p>
      </div> : <p className="text-amber-300">Result recorded without a verifiable confirmation receipt.</p>)}
    {["white","black"].map(side => <div key={side}>
      <p className="break-all"><strong className="capitalize">{side}</strong> · {game[side==="white"?"player1_id":"player2_id"]}</p>
      <p>Last contact {when(game[side+"_last_seen_at"])} · {game[side+"_focus_loss_count"] ?? "Unknown"} focus losses</p>
      {game[side+"_disconnected_at"] && <p>Disconnect detected {when(game[side+"_disconnected_at"])}</p>}
      {game[side+"_reconnected_at"] && <p>Last return {when(game[side+"_reconnected_at"])}</p>}
    </div>)}
    {events === false ? <button onClick={()=>setRefresh(n=>n+1)}>Event history unavailable · Retry</button>
      : !events ? <p>Loading event history…</p>
      : !events.length ? <p>No review events on file. Older games and requests that never reached the server may have gaps.</p>
      : <details><summary className="cursor-pointer text-[#E8C85A]">{events.length>200?"Latest 200":events.length} review events · Newest first</summary>
        {events.slice(0,200).map(row=><div key={row.id} className="border-t border-white/10 py-2">
          <p>{when(row.occurred_at)} · {row.side} · After {row.ply} half-moves</p>
          <p>{label(row.kind)} · {label(row.outcome)} · {row.reason.split("/").map(label).join(" / ")}</p>
          <p className="text-white/60">{row.attempts} attempt(s) · {row.elapsed_ms} ms processing</p>
          <p className="break-all text-white/50">Request {row.request_id}</p>
        </div>)}
      </details>}
  </div>;
}
