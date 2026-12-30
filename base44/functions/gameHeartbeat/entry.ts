import { gameReview } from '../../shared/gameReview.js';
import { guardGameMutations } from '../../shared/gameMutationGuard.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { checkDisconnectTimeout, getDisconnectState } from '../../shared/disconnectPolicy.js';

Deno.serve(async (req) => {
  try {
    const raw = createClientFromRequest(req);
    let base44 = guardGameMutations(raw, { waitForLease: true });
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { gameId } = await req.json();
    if (!gameId) return Response.json({ error: 'gameId is required' }, { status: 400 });
    let game = await base44.asServiceRole.entities.Game.get(gameId);
    if (!game) return Response.json({ error: 'Game not found' }, { status: 404 });
    if (Number(game.launch_epoch) !== 2) return Response.json({ error: 'Game not available' }, { status: 410 });
    const match = await base44.asServiceRole.entities.Match.get(game.match_id);
    if (!match) return Response.json({ error: 'Match not found' }, { status: 404 });
    if (![match.player1_id, match.player2_id].includes(user.id))
      return Response.json({ error: 'You are not a player in this match' }, { status: 403 });
    if (game.status !== 'active') return Response.json({ game, server_now_ms: Date.now() });

    const color = match.player1_id === user.id ? 'white' : 'black';
    const review = gameReview(raw, game, user.id, color, 'heartbeat');
    let conflict = '';
    let contactSaved = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (attempt > 1) {
          base44 = guardGameMutations(raw, { waitForLease: true });
          game = await base44.asServiceRole.entities.Game.get(gameId);
          if (!game || game.match_id !== match.id || Number(game.launch_epoch) !== 2)
            throw Object.assign(new Error('Game unavailable'), {status:409, code:'position_changed'});
          if (game.status !== 'active') {
            await review.record('game_ended', conflict, attempt);
            return Response.json({ game, server_now_ms: Date.now() });
          }
        }
        const now = Date.now();
        // Record the returning player FIRST. They may resume until the result has
        // actually committed; a late heartbeat can never reopen a completed game.
        const disconnectedAt = Date.parse(game[color + '_disconnected_at'] || '');
        const updated = await base44.asServiceRole.entities.Game.update(game.id, {
          [color + '_last_seen_at']: new Date(now).toISOString(),
          [color + '_disconnected_at']: '',
          [color + '_disconnect_policy_version']: '',
          ...(Number.isFinite(disconnectedAt) ? {
            [color + '_reconnected_at']: new Date(now).toISOString(),
            [color + '_total_disconnected_ms']: Math.max(0, Number(game[color + '_total_disconnected_ms']) || 0) + Math.max(0, now - disconnectedAt),
          } : {}),
          ...(game.disconnect_timeout_candidate_color === color ? {
            disconnect_timeout_candidate_at: '', disconnect_timeout_candidate_color: '',
          } : {}),
        });
        contactSaved = true;
        // A confirmed disconnect can expire on either side's turn.
        const result = await checkDisconnectTimeout(base44, updated, match, now);
        const latest = result.game || updated;
        if (conflict || Number.isFinite(disconnectedAt))
          await review.record(conflict ? 'recovered' : 'reconnected', conflict || 'contact_restored', attempt);
        return Response.json({ game: latest, server_now_ms: Date.now(), disconnect: getDisconnectState(match, latest) });
      } catch (error) {
        const reason = ['game_lease_busy','position_changed','contact_changed'].includes(error.code)
          ? error.code : error.status === 409 ? 'other_conflict' : 'server_error';
        if (attempt === 1 && error.status === 409 && reason !== 'other_conflict') {
          conflict = reason;
          continue;
        }
        await review.record(contactSaved ? 'contact_saved_check_failed' : 'failed',
          conflict && conflict !== reason ? conflict + '/' + reason : reason, attempt);
        throw error;
      }
    }
  } catch (error) {
    return Response.json({ error: error.message }, { status: error.status || 500 });
  }
});
