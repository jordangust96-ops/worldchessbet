// Deterministic, no-network, no-email verification of the blocked-jurisdiction
// notification feature: opt-in prompt eligibility, region data + validation,
// one-preference-per-user upsert shape, RLS presence, centralized approved-
// location matching (incl. parity with the frontend allowlist), the at-most-
// once claim/send state machine, the branded template/CTA, the no-PII demand
// summary, the daily scheduled workflow, and preservation of the existing
// route-order / single-MaxMind-check / cache behavior.
//
// Runs under plain Node (`node scripts/validate-jurisdiction-waitlist.mjs`),
// makes NO requests to MaxMind or Base44, imports NO JSX, sends NO email, and
// invokes NO backend function. It exercises the pure helpers in
// base44/shared/jurisdictionRegions.js and src/lib/jurisdictionAccess.js and
// statically asserts the source files wire enforcement correctly.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const {
  APPROVED_STATES,
  US_REGIONS,
  ISO_COUNTRIES,
  normalizeCountryCode,
  normalizeRegionCode,
  isValidIsoCountry,
  isValidUsRegion,
  getCountryName,
  getRegionName,
  isLocationApproved,
} = await import('../base44/shared/jurisdictionRegions.js');

const { APPROVED_STATES: FRONTEND_APPROVED_STATES } = await import('../src/lib/jurisdictionConfig.js');
const { evaluateJurisdictionAccess } = await import('../src/lib/jurisdictionAccess.js');

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); pass++; };

// ---------------------------------------------------------------------------
// 1. Region data integrity + parity with the frontend allowlist
// ---------------------------------------------------------------------------
eq(APPROVED_STATES, ['AR', 'CO', 'GA', 'IA', 'KS', 'ND', 'TX', 'VA', 'WI', 'WY'], 'shared approved states is the Tier 1 set');
eq(APPROVED_STATES, FRONTEND_APPROVED_STATES, 'PARITY: backend shared APPROVED_STATES === frontend jurisdictionConfig APPROVED_STATES');
ok(ISO_COUNTRIES.length === 249, 'ISO_COUNTRIES has all 249 officially-assigned codes');
ok(new Set(ISO_COUNTRIES.map((c) => c.code)).size === 249, 'ISO country codes are unique');
ok(ISO_COUNTRIES.some((c) => c.code === 'US'), 'United States present');
ok(US_REGIONS.length === 51, 'US_REGIONS has 50 states + DC');
ok(new Set(US_REGIONS.map((r) => r.code)).size === 51, 'US region codes are unique');
ok(US_REGIONS.some((r) => r.code === 'DC'), 'District of Columbia present');
ok(APPROVED_STATES.every((s) => US_REGIONS.some((r) => r.code === s)), 'every approved state is a valid US region');

// ---------------------------------------------------------------------------
// 2. Validation + normalization
// ---------------------------------------------------------------------------
ok(normalizeCountryCode(' us ') === 'US', 'country normalized to uppercase');
ok(normalizeRegionCode(' tx ') === 'TX', 'region normalized to uppercase');
ok(isValidIsoCountry('US') === true, 'US is a valid ISO country');
ok(isValidIsoCountry('us') === false, 'lowercase ISO code rejected (case-sensitive)');
ok(isValidIsoCountry('XX') === false, 'unknown ISO country rejected');
ok(isValidIsoCountry('') === false, 'empty country rejected');
ok(isValidUsRegion('TX') === true, 'TX is a valid US region');
ok(isValidUsRegion('tx') === false, 'lowercase US region rejected');
ok(isValidUsRegion('ZZ') === false, 'unknown US region rejected');
ok(isValidUsRegion('') === false, 'empty US region rejected');
eq(getCountryName('US'), 'United States', 'US country name');
eq(getRegionName('TX'), 'Texas', 'TX region name');
eq(getRegionName('AR'), 'Arkansas', 'AR region name (alphabetical parity with required copy)');
eq(getCountryName('XX'), '', 'unknown country name is empty');

// ---------------------------------------------------------------------------
// 3. Centralized approved-location matching (shared by geogating + processor)
// ---------------------------------------------------------------------------
ok(isLocationApproved('US', 'TX') === true, 'US+TX approved');
ok(isLocationApproved('US', 'MI') === false, 'US+unapproved state NOT approved');
ok(isLocationApproved('US', '') === false, 'US+empty region NOT approved');
ok(isLocationApproved('US', null) === false, 'US+null region NOT approved');
ok(isLocationApproved('CA', 'ON') === false, 'non-US NOT approved (Tier 1 is US-only)');
ok(isLocationApproved('', '') === false, 'empty NOT approved');
ok(isLocationApproved('us', 'tx') === false, 'non-normalized input NOT approved (case-sensitive)');

// ---------------------------------------------------------------------------
// 4. Opt-in prompt eligibility (positively blocked ONLY)
// ---------------------------------------------------------------------------
const baseApproved = { enforcementEnabled: true, status: 'approved', approved: true, country: 'US', state: 'TX' };
ok(evaluateJurisdictionAccess(baseApproved).allowed === true, 'approved -> allowed');
ok(evaluateJurisdictionAccess(baseApproved).promptEligible === false, 'approved -> NOT prompt eligible');

const blocked = { enforcementEnabled: true, status: 'blocked', approved: false, country: 'US', state: 'MI' };
eq(evaluateJurisdictionAccess(blocked).allowed, false, 'blocked -> not allowed');
eq(evaluateJurisdictionAccess(blocked).promptEligible, true, 'positively blocked -> prompt eligible');

const blockedNonUs = { enforcementEnabled: true, status: 'blocked', approved: false, country: 'CA', state: 'ON' };
eq(evaluateJurisdictionAccess(blockedNonUs).promptEligible, true, 'non-US blocked -> prompt eligible');

// Unverifiable / disabled / anonymizer -> NEVER prompt.
eq(evaluateJurisdictionAccess({ enforcementEnabled: true, status: 'unknown', approved: false, country: 'US', state: 'TX' }).promptEligible, false, 'unknown -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({ enforcementEnabled: true, status: 'verification_failed', approved: false, country: 'US', state: 'TX' }).promptEligible, false, 'verification_failed -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({ ...blocked, vpnDetected: true }).promptEligible, false, 'blocked+vpnDetected -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({ ...blocked, isAnonymousVpn: true }).promptEligible, false, 'blocked+anonymizer signal -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({ enforcementEnabled: false, status: 'approved', approved: true, country: 'US', state: 'TX' }).promptEligible, false, 'disabled enforcement -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({ enforcementEnabled: undefined, status: 'blocked', approved: false, country: 'US', state: 'MI' }).promptEligible, false, 'undefined enforcement -> NOT prompt eligible');
eq(evaluateJurisdictionAccess(null).promptEligible, false, 'null response -> NOT prompt eligible');
eq(evaluateJurisdictionAccess({}).promptEligible, false, 'empty response -> NOT prompt eligible');
// Even an "approved" status with an unapproved state must NOT be allowed nor prompt.
eq(evaluateJurisdictionAccess({ ...baseApproved, state: 'MI' }.allowed === undefined ? { ...baseApproved, state: 'MI' } : { ...baseApproved, state: 'MI' }).allowed, false, 'approved status + unapproved state -> not allowed');
eq(evaluateJurisdictionAccess({ ...baseApproved, state: 'MI' }).promptEligible, false, 'approved status + unapproved state -> NOT prompt eligible');

// ---------------------------------------------------------------------------
// 5. One preference per user (static source: upsert)
// ---------------------------------------------------------------------------
const upsertSrc = await read('base44/functions/upsertJurisdictionInterest/entry.ts');
ok(/base44\.auth\.me\(\)/.test(upsertSrc), 'upsert derives identity from auth.me()');
ok(/user\.id/.test(upsertSrc) && /user\.email/.test(upsertSrc), 'upsert uses authenticated user id + email');
ok(!/body\?\.(user_id|email)/.test(upsertSrc), 'upsert never reads recipient identity from the body');
ok(/filter\(\s*\{\s*user_id:\s*user\.id,\s*is_active:\s*true,\s*launch_epoch:\s*2\s*\}/.test(upsertSrc), 'upsert filters active preferences by the caller and current launch epoch');
ok(/is_active:\s*false/.test(upsertSrc), 'upsert deactivates stale duplicates');
ok(/isValidIsoCountry/.test(upsertSrc), 'upsert validates ISO country');
ok(/isValidUsRegion/.test(upsertSrc), 'upsert validates US region');
ok(/rawCountry\s*===\s*'US'/.test(upsertSrc), 'US region required only when country is US');
ok(!/Email|SendEmail|emailTemplate/.test(upsertSrc), 'upsert NEVER sends email or imports the email template (no confirmation on opt-in)');

// ---------------------------------------------------------------------------
// 6. RLS presence (one own row; admin read/update all; no public; no user delete)
// ---------------------------------------------------------------------------
const entitySrc = await read('base44/entities/JurisdictionInterest.jsonc');
const entity = JSON.parse(entitySrc);
eq(entity.name, 'JurisdictionInterest', 'entity name');
eq(entity.properties.launch_epoch.type, 'integer', 'live data schema declares the epoch written by the upsert');
ok(!/(processing_claimed_at|notified_at|last_failed_at):\s*null/.test(upsertSrc), 'upsert does not submit null for optional date-time fields');
const required = ['user_id', 'email', 'selected_country_code', 'selected_country_name', 'consent_at', 'source', 'status'];
ok(required.every((f) => entity.required.includes(f)), 'required fields present');
const props = Object.keys(entity.properties);
for (const f of ['processing_claimed_at', 'notified_at', 'last_failed_at', 'attempts', 'last_error', 'is_active', 'selected_region_code', 'selected_region_name']) {
  ok(props.includes(f), `audit/processing field present: ${f}`);
}
eq(entity.properties.status.enum, ['pending', 'processing', 'notified', 'failed'], 'status state machine enum');
ok(JSON.stringify(entity.rls.create) === JSON.stringify({ 'data.user_id': '{{user.id}}' }), 'RLS create: only own row (no public)');
ok(entity.rls.read.$or && JSON.stringify(entity.rls.read.$or[0]) === JSON.stringify({ 'data.user_id': '{{user.id}}' }) && JSON.stringify(entity.rls.read.$or[1]) === JSON.stringify({ user_condition: { role: 'admin' } }), 'RLS read: own or admin');
ok(entity.rls.update.$or && JSON.stringify(entity.rls.update.$or[0]) === JSON.stringify({ 'data.user_id': '{{user.id}}' }), 'RLS update: includes own');
ok(JSON.stringify(entity.rls.delete) === JSON.stringify({ user_condition: { role: 'admin' } }), 'RLS delete: admin only (users cannot delete)');

// ---------------------------------------------------------------------------
// 7. Centralized approved-location matching wired into BOTH paths (static)
// ---------------------------------------------------------------------------
const getCurrentSrc = await read('base44/shared/requestJurisdiction.ts');
ok(getCurrentSrc.includes("from './jurisdictionRegions.js'"), 'getCurrentJurisdiction imports the shared regions module');
ok(/isLocationApproved\(country,\s*state\)/.test(getCurrentSrc) || /isLocationApproved\(/.test(getCurrentSrc), 'getCurrentJurisdiction uses isLocationApproved');
ok(!/const APPROVED_STATES\s*=\s*\[/.test(getCurrentSrc), 'getCurrentJurisdiction no longer hard-codes APPROVED_STATES (centralized)');

const processSrc = await read('base44/functions/processJurisdictionApprovalNotifications/entry.ts');
ok(processSrc.includes("from '../../shared/jurisdictionRegions.js'"), 'processor imports shared regions module');
ok(/isLocationApproved\(row\.selected_country_code,\s*row\.selected_region_code\)/.test(processSrc), 'processor uses isLocationApproved on the stored preference');
ok(!/geoip\.maxmind\.com|lookupWithMaxMind|import .*getCurrentJurisdiction/.test(processSrc) && !/\bgetCurrentJurisdiction\s*\(/.test(processSrc), 'processor never calls MaxMind or getCurrentJurisdiction');

// ---------------------------------------------------------------------------
// 8. At-most-once claim/send state machine (static)
// ---------------------------------------------------------------------------
ok(/filter\(\s*\{\s*is_active:\s*true,\s*status:\s*'pending'\s*\}/.test(processSrc), 'processor selects ONLY pending active rows');
ok(/MAX_BATCH\s*=\s*\d+/.test(processSrc), 'processor uses a bounded batch');
ok(/status:\s*'processing'/.test(processSrc) && /processing_claimed_at/.test(processSrc), 'processor claims row -> processing before send');
ok(/SendEmail/.test(processSrc), 'processor calls SendEmail (launch notice only)');
ok(/status:\s*'notified'/.test(processSrc) && /notified_at/.test(processSrc), 'processor marks notified after success');
ok(/status:\s*'failed'/.test(processSrc) && /last_failed_at/.test(processSrc) && /last_error/.test(processSrc), 'processor records safe failure state');
// Only a verified admin identity may process notifications.
ok(/caller\.role\s*!==\s*'admin'/.test(processSrc), 'processor denies every non-admin caller');

// ---------------------------------------------------------------------------
// 9. Branded template + CTA (static)
// ---------------------------------------------------------------------------
ok(processSrc.includes("from '../../shared/emailTemplate.ts'"), 'processor reuses shared branded email template');
ok(/ctaText:\s*'Play ChessBet'/.test(processSrc), 'processor CTA is "Play ChessBet"');
ok(/ctaUrl:\s*appUrl/.test(processSrc), 'processor CTA links to the app');
ok(/from_name:\s*'ChessBet'/.test(processSrc), 'processor sends as from_name ChessBet');
ok(/APP_URL/.test(processSrc), 'processor reads APP_URL for branded links');
ok(/reason for the email/i.test(processSrc) || /notify you when ChessBet becomes available/.test(processSrc), 'processor body explains the reason for the email');

// ---------------------------------------------------------------------------
// 10. Demand summary: no PII, admin-only, sorted by demand (static)
// ---------------------------------------------------------------------------
const demandSrc = await read('base44/functions/getJurisdictionDemandSummary/entry.ts');
ok(/role\s*!==\s*'admin'/.test(demandSrc) || /role\s*===\s*'admin'/.test(demandSrc), 'demand summary is admin-only');
ok(/sort\(\(a,\s*b\)\s*=>\s*b\.count\s*-\s*a\.count/.test(demandSrc), 'demand summary sorts by count desc (demand)');
ok(demandSrc.includes('by_country') && demandSrc.includes('by_region') && demandSrc.includes('by_status'), 'demand summary returns aggregates');
ok(!/\bemail\b\s*:/.test(demandSrc) && !/\buser_id\b\s*:/.test(demandSrc), 'demand summary returns NO email or user_id PII');

// ---------------------------------------------------------------------------
// 11. Daily scheduled workflow calls ONLY the processor (never MaxMind) (static)
// ---------------------------------------------------------------------------
const workflowSrc = await read('base44/workflows/JurisdictionApprovalNotifications.jsonc');
const workflow = JSON.parse(workflowSrc);
eq(workflow.trigger.config.trigger_type, 'scheduled', 'workflow trigger is scheduled');
eq(workflow.trigger.config.cron_expression, '30 9 * * *', 'workflow runs daily at 09:30 America/Detroit');
eq(workflow.trigger.config.timezone, 'America/Detroit', 'workflow timezone is America/Detroit');
const task = workflow.definition.do[0].process_notifications;
eq(task.call, 'invoke_backend_function', 'workflow tasks invoke a backend function');
eq(task.with.function_name, 'processJurisdictionApprovalNotifications', 'workflow calls the processor');
eq(task.then, 'end', 'workflow terminates after the processor');
ok(!/lookupWithMaxMind|geoip\.maxmind\.com|\bgetCurrentJurisdiction\b/.test(workflowSrc), 'workflow never schedules MaxMind');

// ---------------------------------------------------------------------------
// 12. Guard wires opt-in ONLY when prompt eligible; preserves single check +
//     route order / cache / fail-closed behavior (static)
// ---------------------------------------------------------------------------
const depositSrc = await read('src/components/wallet/DepositLocationStep.jsx');
ok(depositSrc.includes('blocked && !checking && decision.promptEligible && <JurisdictionWaitlistOptIn'), 'deposit waitlist is shown only for a positively blocked jurisdiction');
ok(depositSrc.includes('userEmail={user?.email}'), 'deposit waitlist uses authenticated email');
ok(depositSrc.includes('onClick={checkLocation}'), 'location lookup requires explicit deposit intent');
ok(!/useEffect|setTimeout|setInterval|addEventListener/.test(depositSrc), 'no automatic location checks');
ok(depositSrc.includes('inProgress.current'), 'concurrent checks remain deduplicated');
ok(depositSrc.includes('APPROVED_STATES') && depositSrc.includes('getRegionName'), 'deposit failure shows approved jurisdictions');
ok(!/contact support|mailto:|keep browsing/i.test(depositSrc), 'location results omit removed support and browsing notes');

const optInSrc = await read('src/components/jurisdiction/JurisdictionWaitlistOptIn.jsx');
ok(optInSrc.includes('ISO_COUNTRIES'), 'opt-in lists all ISO countries');
ok(optInSrc.includes('US_REGIONS'), 'opt-in lists all US regions');
ok(!/<input[^>]*type=["']email["']/.test(optInSrc), 'opt-in never renders a free-form email input');
ok(optInSrc.includes('upsertJurisdictionInterest'), 'opt-in calls the upsert function');
ok(optInSrc.includes('onSubmit={handleSubmit}') && !/Confirm location|Save preference|Please confirm/.test(optInSrc), 'one form submits the preference without a second confirmation');
ok(optInSrc.includes('data?.ok !== true'), 'success requires an explicit save acknowledgement');
ok(/export default function JurisdictionWaitlistOptIn\(\s*\{\s*userEmail\s*[,}]/.test(optInSrc), 'opt-in takes userEmail prop (not a free-form field)');

// JurisdictionPanel demand section present (admin aggregate).
const panelSrc = await read('src/components/integrity/JurisdictionPanel.jsx');
ok(panelSrc.includes('JurisdictionDemandSection'), 'admin JurisdictionPanel renders a demand section');
ok(panelSrc.includes('getJurisdictionDemandSummary'), 'admin JurisdictionPanel fetches the demand summary');

// ---------------------------------------------------------------------------
// 13. Route order preserved (auth guard -> MFA -> policy; jurisdiction only at deposit intent)
// ---------------------------------------------------------------------------
const appSrc = await read('src/AuthenticatedApplication.jsx');
const prIdx = appSrc.indexOf('<Route element={<ProtectedRoute');

const mfaIdx = appSrc.indexOf('<Route element={<MfaGuard');
const policyIdx = appSrc.indexOf('<Route element={<PolicyAcceptanceGuard');
ok(prIdx !== -1 && mfaIdx !== -1 && policyIdx !== -1, 'auth, MFA and policy guards remain present');
ok(!appSrc.includes('JurisdictionAccessGuard'), 'browsing routes have no automatic jurisdiction guard');
ok(prIdx < mfaIdx, 'authentication precedes MFA');
ok(mfaIdx < policyIdx, 'MfaGuard still precedes PolicyAcceptanceGuard');

// ---------------------------------------------------------------------------
// 14. No MaxMind / no email performed by THIS test file
// ---------------------------------------------------------------------------
const thisSrc = await read('scripts/validate-jurisdiction-waitlist.mjs');
ok(!/core\.SendEmail|base44\.auth\.me|base44\.entities\.[A-Za-z]+\.(create|update|filter|list)/.test(thisSrc.replace(/read\(.*?\)/g, '')), 'test file performs no SendEmail / auth.me / live entity calls');

// ---------------------------------------------------------------------------
// 15. Processor auth gate: verified admin/workflow identity only.
//     Retired workflow bearer tokens no longer grant any access.
// ---------------------------------------------------------------------------
ok(/await base44\.auth\.me\(\)\.catch/.test(processSrc), 'processor verifies caller identity and fails closed');
ok(/if \(!caller\)/.test(processSrc) && /status:\s*401/.test(processSrc), 'missing and invalid sessions receive 401');
ok(/caller\.role\s*!==\s*'admin'/.test(processSrc) && /status:\s*403/.test(processSrc), 'non-admin callers receive 403');
ok(!/run_token|JURISDICTION_PROCESSOR_RUN_TOKEN|timingSafeStringEqual/.test(processSrc), 'retired bearer-token authorization is absent');
{
  const authGateIdx = processSrc.indexOf('Forbidden');
  const firstSvcIdx = processSrc.search(/svc\.\w+\.(filter|create|update|list|get)|asServiceRole\.integrations/);
  ok(authGateIdx !== -1 && firstSvcIdx !== -1 && authGateIdx < firstSvcIdx, 'authorization gate precedes every service-role read/write/email');
}
{
  const wfArgs = workflow.definition.do[0].process_notifications.with.args || {};
  eq(Object.keys(wfArgs).length, 0, 'workflow uses platform authentication without a reusable secret');
}

console.log(`jurisdiction-waitlist: ${pass} assertions passed (no network, no email).`);
ok(optInSrc.includes('Get notified when ChessBet becomes available') && optInSrc.includes('Notify me'), 'notification invitation is explained');
ok(optInSrc.includes('initialCountry') && optInSrc.includes('initialRegion'), 'detected jurisdiction can prefill the editable choice');
