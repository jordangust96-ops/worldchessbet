import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return Response.json({error:'method'}, {status:405});
  try {
    const client = createClientFromRequest(req);
    const caller = await client.auth.me().catch(() => null);
    if (caller?.role !== 'admin') return Response.json({error:'forbidden'}, {status:403});
    const { requestId } = await req.json();
    if (typeof requestId !== 'string' || !/^[a-f0-9]{24}$/.test(requestId))
      return Response.json({error:'invalid_request'}, {status:400});
    const svc = client.asServiceRole;
    const row = await svc.entities.AccountDeletionRequest.get(requestId);
    if (!row || row.id !== requestId || row.status === 'completed') return Response.json({skipped:true});
    const test = row.user_id === 'system:deletion-notification-test' && !row.contact_email;
    const ref = requestId.slice(-8).toUpperCase();
    const fmt = (s: string) => Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString('en-US',{timeZone:'America/Detroit',dateStyle:'medium',timeStyle:'short'})+' ET' : 'Check the request in the admin queue';
    const title = test ? '[TEST] ChessBet deletion alert' : 'ChessBet: New account deletion request';
    const result = await svc.integrations.Core.SendEmail({
      to:'hello@worldchessbet.com', from_name:'ChessBet Operations',
      subject:title+' #'+ref,
      body:(test ? '<p>Delivery test only. No player action required.</p>' :
        '<p>A player requested account deletion. Review the request and verify ownership before taking action.</p>')+
        '<p>Case #'+ref+'<br>Received: '+fmt(row.requested_at)+'<br>Target: '+fmt(row.target_date)+'</p>'+
        '<p><a href="https://worldchessbet.com/admin/account-deletion">Open the ChessBet deletion queue</a></p>'
    });
    if (result?.error || result?.success === false) throw new Error('send_failed');
    return Response.json({accepted:true,ref});
  } catch {
    console.error('deletion_alert_unconfirmed');
    return Response.json({error:'deletion_alert_unconfirmed'}, {status:502});
  }
});
