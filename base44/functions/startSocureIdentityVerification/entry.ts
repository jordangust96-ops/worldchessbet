import { walletOnboardingLocation } from '../../shared/walletOnboardingLocation.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { identityConfig, startIdentityEvaluation, readIdentityEvaluation, safeHostedUrl } from '../../shared/socureIdentity.ts';
import { hasVerifiedIdentity, KYC_POLICY_VERSION } from '../../shared/identityEligibility.js';
import { encryptComplianceJson } from '../../shared/kycEvidenceArchive.ts';
import { complianceRetentionUntil, requestIpAddress } from '../../shared/achAuthorization.js';
import { acquireUserWalletLock, releaseUserWalletLock } from '../../shared/seamlessAtomicStore.ts';

import { recordSocureDiagnostic, socureDiagnosticSurface } from '../../shared/socureDiagnostics.ts';

Deno.serve(async (req) => {
  let base44, verification;
  let userId = '', lockUserId = '', owner = '', surface = 'unknown', stage = 'account_read', outcome = 'blocked';
  try {
    if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
    base44 = createClientFromRequest(req);
    const caller = await base44.auth.me().catch(() => null);
    if (!caller) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    userId = caller.id;
    const body = await req.json().catch(() => ({}));
    surface = socureDiagnosticSurface(body?.diagnostic_surface);
    const user = await base44.asServiceRole.entities.User.get(caller.id);
    stage = 'account_restricted';
    if (['suspended', 'closed'].includes(user.account_state) || user.withdrawal_hold)
      return Response.json({ error: 'Verification is unavailable while your account is restricted. Contact support.' }, { status: 403 });
    stage = 'configuration';
    const config = identityConfig();
    if (!config.enabled) return Response.json({ error: 'Identity verification is temporarily unavailable.' }, { status: 503 });
    stage = 'already_verified';
    if (await hasVerifiedIdentity(base44, user)) return Response.json({ enabled: true, status: 'verified' });
    stage = 'consent';
    if (body.consent !== true) return Response.json({ error: 'Please consent to identity and age verification.' }, { status: 400 });
    stage = 'location_gate';
    const location = await walletOnboardingLocation(base44, user.id);
    if (!location.allowed) return Response.json({error:location.reason || 'Location verification is required before identity verification.'},{status:403});
    // Validate evidence encryption before starting a billable session.
    stage = 'evidence_readiness';
    await encryptComplianceJson({ readiness: true });
    lockUserId = user.id;
    stage = 'account_lock';
    owner = crypto.randomUUID();
    if (!await acquireUserWalletLock(lockUserId, owner)) {
      owner = '';
      return Response.json({ error: 'Another account request is processing. Please try again shortly.' }, { status: 409 });
    }
    // The callback may have completed while this request waited for the lock.
    stage = 'account_read';
    const lockedUser = await base44.asServiceRole.entities.User.get(user.id);
    stage = 'account_restricted';
    if (['suspended', 'closed'].includes(lockedUser.account_state) || lockedUser.withdrawal_hold)
      return Response.json({ error: 'Your account is restricted. Contact support.' }, { status: 403 });
    stage = 'already_verified';
    if (await hasVerifiedIdentity(base44, lockedUser))
      return Response.json({ enabled: true, status: 'verified' });
    stage = 'existing_attempt_lookup';
    const latest = (await base44.asServiceRole.entities.SocureIdentityVerification.filter(
      { user_id: user.id, policy_version: KYC_POLICY_VERSION }, '-requested_at', 1
    ))[0];
    stage = 'support_review';
    if (latest && ['rejected', 'review_required'].includes(latest.status))
      return Response.json({ error: 'Your verification needs support review. Contact hello@worldchessbet.com.', status: latest.status }, { status: 409 });
    stage = 'completed_attempt';
    if (latest?.completed_at) return Response.json({ enabled: true, status: latest.status });
    if (latest?.status === 'pending') {
      // Only the current account's correlated provider session can be resumed.
      stage = 'existing_account_correlation';
      if (lockedUser.identity_verification_provider !== 'socure' ||
          ![latest.request_id, latest.provider_evaluation_id].includes(lockedUser.identity_provider_reference))
        return Response.json({ enabled: true, status: 'pending' });
      stage = 'existing_provider_read';
      const existing = await readIdentityEvaluation(config, latest.provider_evaluation_id);
      stage = 'existing_attempt_correlation';
      if (existing.id !== latest.request_id || existing.eval_id !== latest.provider_evaluation_id ||
          existing.workflow !== 'consumer_onboarding' || existing.environment_name !== 'Production')
        throw Error('Verification correlation mismatch');
      stage = 'existing_attempt_pending';
      if (latest.completed_at || existing.eval_status !== 'evaluation_paused' ||
          (existing.evaluation_status && existing.evaluation_status !== 'evaluation_paused'))
        return Response.json({ enabled: true, status: 'pending' });
      const hostedUrl = safeHostedUrl(latest.hosted_redirect_uri);
      if (hostedUrl && Date.parse(latest.expires_at || '') > Date.now()) {
        verification = latest;
        stage = 'hosted_link_resumed';
        outcome = 'issued';
        return Response.json({ enabled: true, status: 'pending', redirect_uri: hostedUrl });
      }
    }
    stage = 'attempt_limit';
    const recent = await base44.asServiceRole.entities.SocureIdentityVerification.filter(
      { user_id: user.id, requested_at: { $gte: new Date(Date.now() - 86400000).toISOString() } }, '-requested_at', 4
    );
    if (recent.length >= 3) return Response.json({ error: 'You have reached today’s verification attempt limit. Contact support for help.' }, { status: 429 });
    if (latest?.status === 'pending') {
      stage = 'supersede_incomplete_attempt';
      await base44.asServiceRole.entities.SocureIdentityVerification.update(latest.id,
        { status: 'expired', failure_code: 'restarted_incomplete_session' });
    }
    const now = new Date().toISOString();
    stage = 'create_attempt';
    verification = await base44.asServiceRole.entities.SocureIdentityVerification.create({
      user_id: user.id, request_id: 'chessbet-identity-' + crypto.randomUUID(),
      workflow: 'consumer_onboarding', environment: 'production', policy_version: KYC_POLICY_VERSION,
      consent_version: 'socure-identity-age-2026-09-10', status: 'pending', provider_decision: 'UNKNOWN',
      requested_at: now, request_ip_address: requestIpAddress(req),
      request_user_agent: String(req.headers.get('user-agent') || '').slice(0, 1000),
      retention_until: complianceRetentionUntil(now), expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
    });
    stage = 'link_pending_account';
    // Bind the session before contacting Socure; a fast callback can resolve by request_id.
    await base44.asServiceRole.entities.User.update(user.id, {
      identity_verification_status: 'pending', identity_verification_provider: 'socure',
      identity_provider_reference: verification.request_id, identity_policy_version: KYC_POLICY_VERSION,
      identity_age_verified: false, identity_age_over_18: false, identity_age_over_21: false, account_state: 'provisional',
    });
    stage = 'provider_start';
    const evaluation = await startIdentityEvaluation(config, verification.request_id, user.id);
    stage = 'persist_provider_link';
    await base44.asServiceRole.entities.SocureIdentityVerification.update(verification.id, {
      provider_evaluation_id: evaluation.eval_id, hosted_redirect_uri: evaluation.redirect_uri,
    });
    await base44.asServiceRole.entities.User.update(user.id, { identity_provider_reference: evaluation.eval_id });
    stage = 'hosted_link_issued';
    outcome = 'issued';
    return Response.json({ enabled: true, status: 'pending', redirect_uri: evaluation.redirect_uri });
  } catch (error) {
    outcome = 'error';
    if (stage === 'provider_start') {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') stage = 'provider_start_timeout';
      else if (error?.message === 'socure_identity_start_failed') stage = 'provider_start_response_invalid';
      else stage = 'provider_start_transport_error';
    }
    // An uncertain network outcome stays pending for correlation/recovery, never accepted.
    return Response.json({ error: 'We could not start verification. Please try again shortly or contact support.' }, { status: 503 });
  } finally {
    if (owner && lockUserId) await releaseUserWalletLock(lockUserId, owner).catch(() => {});
    if (base44 && userId) await recordSocureDiagnostic(base44, {
      userId, verificationId: verification?.id, event: 'start', status: outcome, stage, surface,
    }).catch(() => {});
  }
});

