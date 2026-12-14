import { recordIntegrationEvent } from './integrationEvents.ts';

// Use fixed labels and internal record IDs only. Browser markers are diagnostic
// hints, and no event is used as evidence of identity or provider completion.
export function recordSocureDiagnostic(base44, { userId, verificationId = '', event, status, stage, surface = 'unknown' }) {
  const eventType = 'identity.socure_' + event;
  // Successful handoffs and returns are once per attempt. Repeated failures
  // without a case (or repeated sync failures) are grouped by UTC hour.
  const hourly = !verificationId || status === 'error';
  const bucket = hourly ? ':' + new Date().toISOString().slice(0, 13) : '';
  const correlationId = verificationId || userId;
  return recordIntegrationEvent(base44, {
    eventType, aggregateType: 'user', aggregateId: userId, userId, correlationId,
    idempotencyKey: [eventType, correlationId, status, stage].join(':') + bucket,
    status, result: stage, eventData: { surface },
  });
}

export function socureDiagnosticSurface(value) {
  return ['ios_app', 'mobile_web', 'web'].includes(value) ? value : 'unknown';
}
