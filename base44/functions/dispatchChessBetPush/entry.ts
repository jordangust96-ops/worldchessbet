import { createClientFromRequest } from 'npm:@base44/sdk@0.8.48';
import { challengeStartExpired, isChallenge } from '../../shared/challengePolicy.js';
import { claimWebhookEvent, finishWebhookEvent } from '../../shared/seamlessAtomicStore.ts';

const APP_URL = 'https://worldchessbet.com';
const DEPOSIT_ALERT_WINDOW_MS = 30 * 60_000;

const events = {
  challenge_accepted: {
    recipientsEnv: 'CHESSBET_CHALLENGE_PUSH_RECIPIENTS',
    enabledEnv: 'CHESSBET_CHALLENGE_PUSH_ENABLED',
    entity: 'Match',
    preference: 'match_push_enabled',
  },
  deposit_ready: {
    recipientsEnv: 'CHESSBET_DEPOSIT_PUSH_RECIPIENTS',
    enabledEnv: 'CHESSBET_DEPOSIT_PUSH_ENABLED',
    entity: 'WalletTransaction',
    preference: 'wallet_push_enabled',
  },
} as const;

type EventKind = keyof typeof events;

function messageFor(kind: EventKind, record: any, now: number) {
  if (Number(record.launch_epoch) !== 2) return null;
  if (kind === 'challenge_accepted') {
    if (!isChallenge(record) || record.status !== 'preparing' ||
        !record.player1_id || !record.player2_id || record.player1_id === record.player2_id ||
        record.challenge_in_screen_rematch || record.challenge_player1_ready_at ||
        challengeStartExpired(record, now)) return null;

    return {
      user_id: record.player1_id,
      title: 'Challenge accepted',
      content: 'Open ChessBet to confirm you are ready.',
      action_url: `${APP_URL}/play?match=${encodeURIComponent(record.id)}`,
    };
  }

  const playableAt = Date.parse(record.deposit_playable_at || '');
  if (record.type !== 'deposit' || record.status !== 'completed' ||
      record.deposit_hold_status !== 'released' || record.deposit_withdrawal_status === 'returned' ||
      !record.user_id || !Number.isFinite(playableAt) || playableAt > now ||
      now - playableAt >= DEPOSIT_ALERT_WINDOW_MS) return null;

  return {
    user_id: record.user_id,
    title: 'Wallet update',
    content: 'Open ChessBet to see your latest wallet activity.',
    action_url: `${APP_URL}/wallet`,
  };
}

function skipped(reason: string) {
  return Response.json({ status: 'skipped', reason });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });

  let eventKind: EventKind | undefined;
  try {
    const base44 = createClientFromRequest(req);
    const caller = await base44.auth.me().catch(() => null);
    if (!caller) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (caller.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const body = await req.json().catch(() => null);
    const kind = body?.kind;
    const recordId = body?.recordId;
    if ((kind !== 'challenge_accepted' && kind !== 'deposit_ready') ||
        typeof recordId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(recordId)) {
      return Response.json({ error: 'Invalid notification event' }, { status: 400 });
    }

    eventKind = kind;
    const config = events[kind as EventKind];
    if (Deno.env.get(config.enabledEnv) !== 'true') return skipped('disabled');
    const allowedRecipients = new Set((Deno.env.get(config.recipientsEnv) || '')
      .split(',').map(id => id.trim()).filter(id => /^[a-zA-Z0-9_-]{1,100}$/.test(id)));
    if (allowedRecipients.size === 0) return skipped('no_pilot_recipients');

    const service = base44.asServiceRole;
    const readRecord = () => service.entities[config.entity].get(recordId)
      .catch((error) => {
        if (error?.status === 404) return null;
        throw error;
      });
    const record = await readRecord();
    if (!record || record.id !== recordId) return skipped('missing_record');
    const candidate = messageFor(kind, record, Date.now());
    if (!candidate || !allowedRecipients.has(candidate.user_id)) return skipped('not_eligible');
    const recipient = await service.entities.User.get(candidate.user_id);
    if (!recipient || recipient.disabled === true || ['closed', 'suspended'].includes(recipient.account_state)) {
      return skipped('recipient_unavailable');
    }
    if (recipient[config.preference] === false) return skipped('preference_off');

    const eventKey = `native-push:${kind}:${recordId}`;
    const owner = crypto.randomUUID();
    const claim = await claimWebhookEvent(eventKey, eventKey, owner);
    if (claim?.claim !== 'owned') return skipped(claim?.claim === 'completed' ? 'already_attempted' : 'busy');

    const latest = await readRecord();
    const message = latest?.id === recordId ? messageFor(kind, latest, Date.now()) : null;
    if (!message || message.user_id !== candidate.user_id) {
      await finishWebhookEvent(eventKey, eventKey, owner, 'retryable', 'no_longer_eligible');
      return skipped('no_longer_eligible');
    }

    // Consume this event before contacting the provider. A response can be lost
    // after the push was delivered, so retrying a send could alert twice.
    const receipt = await finishWebhookEvent(eventKey, eventKey, owner, 'completed');
    if (receipt?.state !== 'completed') return skipped('attempt_not_recorded');

    await service.integrations.Core.SendPushNotification(message);
    console.info(JSON.stringify({ event: 'chessbet_native_push', kind, status: 'submitted' }));
    return Response.json({ status: 'submitted' });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'chessbet_native_push',
      kind: eventKind,
      status: 'failed',
      ...(Number.isInteger(error?.status) ? { http_status: error.status } : {}),
    }));
    return Response.json({ status: 'failed', reason: 'notification_error' }, { status: 502 });
  }
});
