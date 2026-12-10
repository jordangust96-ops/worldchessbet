import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import {
  normalizeCountryCode,
  normalizeRegionCode,
  isValidIsoCountry,
  isValidUsRegion,
  isLocationApproved,
  getCountryName,
  getRegionName,
} from '../../shared/jurisdictionRegions.js';

export default async function upsertJurisdictionInterest(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ error: 'sign_in_required' }, { status: 401 });
    if (!user.email) return Response.json({ error: 'account_email_missing' }, { status: 400 });

    const body = await req.json().catch(() => null);
    const rawCountry = normalizeCountryCode(body?.selectedCountryCode);
    const rawRegion = normalizeRegionCode(body?.selectedRegionCode);

    if (!isValidIsoCountry(rawCountry) || (rawCountry === 'US' && !isValidUsRegion(rawRegion))) {
      return Response.json({ error: 'invalid_location' }, { status: 400 });
    }
    if (isLocationApproved(rawCountry, rawRegion)) {
      return Response.json({ error: 'location_already_available' }, { status: 400 });
    }

    const preferences = base44.asServiceRole.entities.JurisdictionInterest;
    const [current, ...duplicates] = await preferences.filter(
      { user_id: user.id, is_active: true, launch_epoch: 2 },
      '-consent_at',
      50,
    );
    const regionCode = rawCountry === 'US' ? rawRegion : '';
    const samePreference = current?.selected_country_code === rawCountry
      && (current.selected_region_code || '') === regionCode
      && current.email === user.email;
    const fields = {
      launch_epoch: 2,
      user_id: user.id,
      email: user.email,
      selected_country_code: rawCountry,
      selected_country_name: getCountryName(rawCountry) || rawCountry,
      selected_region_code: regionCode,
      selected_region_name: regionCode ? (getRegionName(regionCode) || regionCode) : '',
      source: 'jurisdiction_guard',
      status: 'pending',
      consent_at: new Date().toISOString(),
      is_active: true,
      attempts: 0,
      last_error: '',
    };

    let record = current;
    if (current?.status === 'processing') {
      if (!samePreference) {
        return Response.json({ error: 'notification_processing' }, { status: 409 });
      }
    } else if (!samePreference || current.status !== 'pending') {
      record = current
        ? await preferences.update(current.id, fields)
        : await preferences.create(fields);
    }

    for (const duplicate of duplicates) {
      await preferences.update(duplicate.id, { is_active: false });
    }

    return Response.json({
      ok: true,
      preference: {
        id: record.id,
        selected_country_code: record.selected_country_code,
        selected_country_name: record.selected_country_name,
        selected_region_code: record.selected_region_code,
        selected_region_name: record.selected_region_name,
        status: record.status,
        consent_at: record.consent_at,
      },
    });
  } catch (error) {
    console.error('Jurisdiction notification preference save failed', {
      status: Number(error?.response?.status ?? error?.status ?? 0),
    });
    return Response.json({ error: 'preference_save_failed' }, { status: 500 });
  }
}
