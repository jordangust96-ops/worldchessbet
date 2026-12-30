import { gameReview } from '../../shared/gameReview.js';
import { guardGameMutations } from '../../shared/gameMutationGuard.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { Chess } from 'npm:chess.js@1.0.0';

// Server timestamps are always UTC but can come back without a timezone
// designator (e.g. "2026-07-13T23:48:07.212273"). Parsing a designator-less
// date-time string with the JS Date constructor treats it as LOCAL time, not
// UTC — this silently injects a clock skew if the runtime's local timezone
// isn't UTC. Always force UTC interpretation by appending 'Z' when no offset
// is present. Mirrors the same fix in src/hooks/useChessClock.js and is
// duplicated (not imported) in checkTimeout for the same reason as below.
function parseServerTime(dateStr, fallbackMs) {
  if (!dateStr) return fallbackMs;
  const hasTz = /Z$|[+-]\d{2}:?\d{2}$/.test(dateStr);
  const parsedMs = new Date(hasTz ? dateStr : `${dateStr}Z`).getTime();
  return Number.isFinite(parsedMs) ? parsedMs : fallbackMs;
}

// Authoritative determination of whether a color has sufficient material to
// ever deliver checkmate, used exclusively for timeout resolution (FIDE
// Article 6.9). Mirrors the standard thresholds used by chess engines (bare
// king, king+single minor piece = insufficient; anything else = sufficient).
// Duplicated (not imported) in checkTimeout — backend functions deploy
// independently and cannot share local modules. There is one authoritative
// set of thresholds; keep both copies identical.
function hasSufficientMatingMaterial(fen, color) {
  const boardPart = fen.split(' ')[0];
  let pawns = 0, knights = 0, bishops = 0, rooks = 0, queens = 0;
  for (const ch of boardPart) {
    if (ch === '/' || (ch >= '1' && ch <= '8')) continue;
    const pieceColor = ch === ch.toUpperCase() ? 'w' : 'b';
    if (pieceColor !== color) continue;
    switch (ch.toLowerCase()) {
      case 'p': pawns++; break;
      case 'n': knights++; break;
      case 'b': bishops++; break;
      case 'r': rooks++; break;
      case 'q': queens++; break;
    }
  }
  if (pawns > 0 || rooks > 0 || queens > 0) return true;
  return knights + bishops >= 2;
}

Deno.serve(async (req) => {
  let review;
  try {
    const base44 = guardGameMutations(createClientFromRequest(req), { waitForLease: true });
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { gameId, from, to, promotion, expectedFen } = await req.json();
    if (!gameId || !from || !to || typeof expectedFen !== 'string' || !expectedFen) {
      return Response.json({ error: 'gameId, from, to, and expectedFen are required' }, { status: 400 });
    }

    const game = await base44.asServiceRole.entities.Game.get(gameId);
    if (!game) return Response.json({ error: 'Game not found' }, { status: 404 });
    if (Number(game.launch_epoch) !== 2) return Response.json({ error: 'Game not available' }, { status: 410 });
    const match = await base44.asServiceRole.entities.Match.get(game.match_id);
    if (!match) return Response.json({ error: 'Match not found' }, { status: 404 });

    const isP1 = match.player1_id === user.id;
    const isP2 = match.player2_id === user.id;
    if (!isP1 && !isP2) {
      return Response.json({ error: 'You are not a player in this match' }, { status: 403 });
    }

    review = gameReview(base44, game, user.id, isP1 ? 'white' : 'black', 'move');
    if (game.status === 'completed') {
      await review.record('rejected', 'game_ended');
      return Response.json({ error: 'Game has already ended' }, { status: 400 });
    }
    if (expectedFen && expectedFen !== game.fen) {
      await review.record('rejected', 'position_changed');
      return Response.json({ error: 'Game state changed; refresh before moving' }, { status: 409 });
    }

    // Rebuild the chess.js instance by replaying the full recorded move
    // history (rather than just loading the current FEN) so chess.pgn()
    // below always returns the complete game record instead of resetting to
    // a bare "[SetUp]/[FEN]" snippet containing only the newest move.
    const chess = new Chess();
    for (const entry of game.move_log || []) {
      chess.move(entry.san);
    }

    if (chess.fen() !== game.fen) {
      console.error(JSON.stringify({event:'game_position_history_mismatch',game_id:gameId}));
      await review.record('rejected', 'history_mismatch');
      return Response.json({ error: 'The saved position needs review. Please reconnect; do not submit another move.' }, { status: 409 });
    }

    const myColor = isP1 ? 'w' : 'b';
    if (chess.turn() !== myColor) {
      await review.record('rejected', 'wrong_turn');
      return Response.json({ error: 'Not your turn' }, { status: 400 });
    }

    // Server-authoritative clock: deduct time elapsed since this player's clock started.
    const now = Date.now();
    const turnStartedAt = parseServerTime(game.turn_started_at, now);
    const elapsedMs = Math.max(0, now - turnStartedAt);
    const moverTimeField = myColor === 'w' ? 'white_time_ms' : 'black_time_ms';
    const moverRemainingMs = Math.floor((game[moverTimeField] ?? 0) - elapsedMs);

    if (moverRemainingMs <= 0) {
      // FIDE Article 6.9: the flagged player only loses if the opponent has
      // sufficient material to deliver checkmate by some legal sequence.
      const opponentColor = myColor === 'w' ? 'b' : 'w';
      const opponentCanMate = hasSufficientMatingMaterial(game.fen, opponentColor);

      const timeoutUpdates = opponentCanMate
        ? {
            status: 'completed',
            result: myColor === 'w' ? 'black_win' : 'white_win',
            winner_id: myColor === 'w' ? match.player2_id : match.player1_id,
            end_reason: 'timeout',
            completed_at: new Date().toISOString(),
            draw_offered_by: '',
            [moverTimeField]: 0,
          }
        : {
            status: 'completed',
            result: 'draw',
            winner_id: '',
            end_reason: 'timeout_vs_insufficient_material',
            completed_at: new Date().toISOString(),
            draw_offered_by: '',
            [moverTimeField]: 0,
          };

      // Re-validate immediately before committing: another action (a
      // resignation, a draw acceptance, the opponent's own move, or the
      // opponent's checkTimeout call) may have already resolved or advanced
      // this game in the time it took to reach this point. Game.update is a
      // merge-patch, not compare-and-set, so without this a stale write here
      // could silently overwrite a correct, already-committed outcome.
      const preCommitGame = await base44.asServiceRole.entities.Game.get(gameId);
      if (!preCommitGame || preCommitGame.status === 'completed' || preCommitGame.fen !== game.fen) {
        await review.record('rejected', 'position_changed');
        return Response.json({ error: 'Game state changed; refresh before moving' }, { status: 409 });
      }

      const timedOutGame = await base44.asServiceRole.entities.Game.update(gameId, timeoutUpdates);
      return Response.json({ game: timedOutGame });
    }

    let move;
    try {
      move = chess.move({ from, to, promotion: promotion || 'q' });
    } catch (e) {
      move = null;
    }

    if (!move) {
      await review.record('rejected', 'illegal_move');
      return Response.json({ error: 'Illegal move' }, { status: 400 });
    }

    const moveTimestamp = new Date().toISOString();
    const updates = {
      fen: chess.fen(),
      pgn: chess.pgn(),
      [moverTimeField]: moverRemainingMs,
      turn_started_at: moveTimestamp,
      // A legal move is also proof of contact, even if a heartbeat was delayed.
      [move.color === 'w' ? 'white_last_seen_at' : 'black_last_seen_at']: moveTimestamp,
      [move.color === 'w' ? 'white_disconnected_at' : 'black_disconnected_at']: '',
      [move.color === 'w' ? 'white_disconnect_policy_version' : 'black_disconnect_policy_version']: '',
      disconnect_timeout_candidate_at: '',
      disconnect_timeout_candidate_color: '',
      // A pending draw offer lapses the moment either side makes another
      // move — standard chess convention, and load-bearing here: without
      // it an offer made many moves ago stays acceptable indefinitely,
      // letting a losing player fall back to a stale offer to avoid a loss.
      draw_offered_by: '',
      move_log: [
        ...(game.move_log || []),
        {
          ply: (game.move_log || []).length + 1,
          color: move.color,
          san: move.san,
          fen_after: chess.fen(),
          timestamp: moveTimestamp,
          remaining_ms: moverRemainingMs,
        },
      ],
    };
    if (!game.started_at) {
      updates.started_at = new Date().toISOString();
    }

    if (chess.isGameOver()) {
      updates.status = 'completed';
      updates.completed_at = new Date().toISOString();
      if (chess.isCheckmate()) {
        updates.result = move.color === 'w' ? 'white_win' : 'black_win';
        updates.winner_id = move.color === 'w' ? match.player1_id : match.player2_id;
        updates.end_reason = 'checkmate';
      } else {
        updates.result = 'draw';
        if (chess.isStalemate()) updates.end_reason = 'stalemate';
        else if (chess.isThreefoldRepetition()) updates.end_reason = 'threefold_repetition';
        else if (chess.isInsufficientMaterial()) updates.end_reason = 'insufficient_material';
        else updates.end_reason = 'fifty_move_rule';
      }
    }

    // Re-validate immediately before committing, for the same reason as the
    // timeout branch above — this covers both a same-player double-submit
    // (fen changed since we read it) and a completion race against
    // resignGame/respondDraw/checkTimeout (status flipped to completed).
    const preCommitGame = await base44.asServiceRole.entities.Game.get(gameId);
    if (!preCommitGame || preCommitGame.status === 'completed' || preCommitGame.fen !== game.fen) {
      await review.record('rejected', 'position_changed');
      return Response.json({ error: 'Game state changed; refresh before moving' }, { status: 409 });
    }

    const updatedGame = await base44.asServiceRole.entities.Game.update(gameId, updates);

    console.info(JSON.stringify({ event:'game_move_committed', game_id:gameId, ply:updates.move_log.length }));
    return Response.json({ game: updatedGame });
  } catch (error) {
    if (review) await review.record('unconfirmed', error.status === 409 ? error.code || 'other_conflict' : 'server_error');
    console.warn(JSON.stringify({ event: 'game_move_rejected', status: error.status || 500, reason: error.code || error.message }));
    return Response.json({ error: error.message }, { status: error.status || 500 });
  }
});
