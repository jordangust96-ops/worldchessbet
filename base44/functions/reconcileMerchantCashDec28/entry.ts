import { createClientFromRequest } from 'npm:@base44/sdk@0.8.48';
import { postLedgerLegs } from '../../shared/ledger.ts';
import { buildMerchantBalanceLookupPath, PATH_ACCOUNT, seamlessRequest } from '../../shared/seamlessAch.ts';
const groupId='seamless:merchant:cash-reconciliation:2026-12-28';
const legs = [
  // Transaction 10006: $10 gross, $9.45 actually received.
  ['processor_fee_clearing',55,0], ['settlement',0,55],
  // Rolling reserve: $1 from settlement and $2.45 from the merchant bank.
  ['seamless_rolling_reserve',345,0], ['settlement',0,100],
  ['merchant_bank_funding',0,245],
  // Merchant transfer 10030.
  ['merchant_bank_funding',0,20], ['settlement',20,0],
].map(([ledgerAccount,d,c])=>({ledgerAccount, debit:Number(d)/100, credit:Number(c)/100, transactionType:'settlement_reconciliation'}));
async function postOnce(base44,caller){
  if (caller?.role!=='admin'||caller.id!=='6a4ed72636c51cb3280d2bc7' ||
    Date.now()>Date.parse('2026-12-28T21:00:00Z')) throw Error('expired_or_unauthorized');
  const db=base44.asServiceRole.entities;
  const existing=await db.LedgerJournalBatch.filter({ledger_group_id:groupId});
  if(existing.length) return {already_posted:true};
  const account=await seamlessRequest('GET',PATH_ACCOUNT);
  const merchant=account?.user_id||account?.account?.user_id||account?.data?.user_id||account?.data?.account?.user_id||account?.user?.user_id||account?.user?.id||account?.id;
  if(!merchant) throw Error('no_merchant');
  const data=await seamlessRequest('GET',buildMerchantBalanceLookupPath(merchant));
  const root=data?.data||data;
  const available=root?.available_balance??root?.available??root?.balance?.available_balance??root?.balance?.available??root?.balance_amount??root?.balance;
  if(Number(available)!==48.40) throw Error('provider_balance_changed');
  const rows=await postLedgerLegs(base44,{
    groupId,actor:'administrator',actorId:caller.id,triggerEvent:'seamless_merchant_cash_reconciliation',
    externalRefType:'provider_transfer',externalRefId:'Seamless ACH 10006; reserve 10024,10038,10043; bank transfer 10030; 2026-12-28',
    updateTransactions:false,legs,
    beforePost:async()=>{
      const systems=await db.SystemLedgerAccount.list('id',100);
      for(const [name,amount] of Object.entries({settlement:-4975,processor_fee_clearing:315,merchant_bank_funding:0,seamless_rolling_reserve:0})){
        const accounts=systems.filter(x=>x.account_name===name);
        if(accounts.length>1||Math.round(Number(accounts[0]?.balance??0)*100)!==amount)throw Error('account_changed');
      }
      const latest=await db.LedgerJournalBatch.filter({launch_epoch:2},'-created_at',1);
      if(latest[0]?.id!=='6b32c3efc8300ae6b20b6fd4')throw Error('journal_changed');
      return true;
    }
  });
  return {posted:rows.length,groupId};
}
Deno.serve(async req=>{
  const base44=createClientFromRequest(req);
  const caller=await base44.auth.me().catch(()=>null);
  const input=await req.json().catch(()=>({}));
  if(req.method!=='POST'||input.confirm!==groupId)return Response.json({applied:false},{status:400});
  try{return Response.json(await postOnce(base44,caller))}
  catch(err){return Response.json({error:String(err?.message||'failed').slice(0,80)},{status:409})}
});
