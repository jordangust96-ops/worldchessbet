import { gameReview } from '../../shared/gameReview.js';
import { guardGameMutations } from '../../shared/gameMutationGuard.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';

Deno.serve(async (req) => {
  let review;
  try {
    const base44 = guardGameMutations(createClientFromRequest(req), { waitForLease: true });
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { gameId, confirmation } = await req.json();
    if (!gameId) return Response.json({ error: 'gameId is required' }, { status: 400 });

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

    review = gameReview(base44, game, user.id, isP1 ? 'white' : 'black', 'resignation');
    const source = confirmation === 'dialog_v1' ? 'dialog_reported' : 'source_unknown';
    console.info(JSON.stringify({event:'resignation_requested', ...review.base, source}));
    if (game.status !== 'active') {
      await review.record('rejected', 'game_inactive');
      return Response.json({error:'Game is not active'}, {status:409});
    }
    const winnerId = isP1 ? match.player2_id : match.player1_id;
    const result = isP1 ? 'black_win' : 'white_win';

    // Re-validate immediately before committing: a checkmate/timeout/draw
    // acceptance may have already resolved this game since the read above.
    // Game.update is a merge-patch, not compare-and-set, so without this a
    // stale resignation could silently overwrite a correct, already-
    // committed outcome (e.g. turning an actual checkmate loss into a
    // resignation record with a different end_reason).
    const preCommitGame = await base44.asServiceRole.entities.Game.get(gameId);
    if (!preCommitGame || preCommitGame.status === 'completed') {
      await review.record('rejected', 'game_ended');
      return Response.json({ error: 'Game has already ended' }, { status: 400 });
    }

    const completed_at = new Date().toISOString();
    const updatedGame = await base44.asServiceRole.entities.Game.update(gameId, {
      status: 'completed',
      result,
      winner_id: winnerId,
      end_reason: 'resignation',
      completed_at,
      resignation_receipt: JSON.stringify({...review.base, source, completed_at}),
      draw_offered_by: '',
    });

    await review.record('committed', source);
    return Response.json({ game: updatedGame });
  } catch (error) {
    if (review) await review.record('unconfirmed', error.status === 409 ? error.code || 'other_conflict' : 'server_error');
    return Response.json({ error: error.message }, { status: error.status || 500 });
  }
});
