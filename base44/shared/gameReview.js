// Only construct after authenticated participant checks. Never copy request bodies.
export function gameReview(client, game, actor, side, kind) {
  const started = Date.now();
  const request_id = crypto.randomUUID();
  const base = { request_id, game_id:game.id, match_id:game.match_id, actor_id:actor,
    side, kind, ply:game.move_log?.length || 0, occurred_at:new Date(started).toISOString() };
  async function record(outcome, reason, attempts = 1) {
    const row = {...base, outcome, reason, attempts, elapsed_ms:Math.max(0, Date.now()-started)};
    console.info(JSON.stringify({event:'game_review', ...row}));
    try {
      await client.asServiceRole.entities.GameReviewEvent.create(row);
    } catch {
      console.warn(JSON.stringify({event:'game_review_write_failed',request_id,game_id:game.id}));
    }
  }
  return {base, record};
}
