// Live check of the shelter-authorization fix (finding SF-1 in docs/SECURITY.md) and of the legitimate workflows.
// Calls ONLY the deployed API, on fresh fictional demo sessions, and creates no AWS resources.
//   A: the original attack (a shelter opening a delivery handover on another shelter's run) must return 403,
//      rejected requests must change nothing, and the legitimate delivery must still work.
//   B: the 20 -> 8 + 12 recovery journey with a dispute, a recount, a redirect and a closed, reconciled delivery.
// Usage (from the repository root):  API_URL=https://<api-id>.execute-api.<region>.amazonaws.com node backend/scripts/verify-authz-live.mjs
// Without API_URL it reads VITE_API_URL from frontend/.env.local. Tokens stay in memory and are never printed.
// It uses 3 of the 300 daily demo sessions.
import { readFileSync } from 'node:fs';
const API = (process.env.API_URL ?? readFileSync(new URL('../../frontend/.env.local', import.meta.url), 'utf8').match(/VITE_API_URL=(\S+)/)[1]).replace(/\/$/, '');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms)); let n=0; const results=[];
const check=(name,ok,detail='')=>{ results.push({name,ok:Boolean(ok)}); console.log(ok?'PASS':'FAIL',name,detail?`(${detail})`:''); };
async function call(token, method, path, body){ const key=`vz-${Date.now()}-${++n}-${Math.random().toString(36).slice(2)}`; for(let i=0;i<7;i++){ let r; try{ r=await fetch(API+path,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(method!=='GET'&&path!=='/sessions'?{'idempotency-key':key}:{})},body:body?JSON.stringify(body):undefined}); }catch(e){ await sleep(800*2**i); continue; } if(r.status===429||r.status===503){await sleep(700*2**i+Math.random()*300);continue;} return {status:r.status,json:await r.json().catch(()=>({}))}; } throw new Error('gave up'); }
async function demo(){ const s=await call(null,'POST','/sessions'); if(s.status!==201) throw new Error('session '+s.status); const t={}; for(const l of s.json.links) t[l.subject?`${l.role}:${l.subject}`:l.role]=l.token; return t; }
const stateOf=async(tok)=> (await call(tok,'GET','/state')).json;
const frozen=(st)=>{ const c=JSON.parse(JSON.stringify(st)); delete c.now; return JSON.stringify(c); };
const total=(st,type='BLANKET')=>st.stock.filter(x=>x.itemType===type).reduce((a,x)=>a+(x.available||0)+(x.reserved||0)+(x.carried||0)+(x.withVolunteers||0)+(x.delivered||0),0);
const run=(st,id)=>st.runs.find(r=>r.id===id);
async function claim(t,need,qty){ const r=await call(t['volunteer:V1'],'POST','/runs',{needId:need,sourcePointId:'P1',qty}); if(r.status!==201) throw new Error('claim '+r.status); return r.json.runId; }
const rep=async(t,who,runId,no,type,qty,needId)=>{ const st=await stateOf(t.coordinator); return call(t[who],'PUT',`/runs/${runId}/handovers/${no}/report`,{handoverType:type,qty,seenVersion:run(st,runId).instructionVersion,...(needId?{needId}:{})}); };

console.log('=== A: the original attack, on a fresh fictional session ===');
{ const t=await demo(); const runId=await claim(t,'N1',20);
  check('A: pickup counts confirm (coordinator + Asha)', (await rep(t,'coordinator',runId,1,'PICKUP',20)).status===200 && (await rep(t,'volunteer:V1',runId,1,'PICKUP',20)).status===200);
  const before=frozen(await stateOf(t.coordinator));
  const x=await rep(t,'shelter:S2',runId,2,'DELIVERY',0,'N2');
  check('A: ORIGINAL ATTACK (Shelter B opens delivery handover on Shelter A\'s run with its own request) -> 403', x.status===403, `status ${x.status} ${x.json.error?.code??''}`);
  for(const need of ['N1','N3','N4']){ const f=await rep(t,'shelter:S2',runId,2,'DELIVERY',5,need); check(`A: forged needId ${need} -> 403`, f.status===403, `status ${f.status}`); }
  check('A: rejected requests changed nothing (coordinator view identical, incl. handovers, runs, needs, stock)', frozen(await stateOf(t.coordinator))===before);
  const sb=await stateOf(t['shelter:S2']); check('A: Shelter B still sees no run of Shelter A', sb.runs.length===0, `runs visible: ${sb.runs.length}`);
  check('A: legitimate volunteer report is NOT blocked (was 409 before the fix)', (await rep(t,'volunteer:V1',runId,2,'DELIVERY',20,'N1')).status===200);
  const against=await rep(t,'shelter:S2',runId,2,'DELIVERY',7,'N2'); const against2=await rep(t,'shelter:S2',runId,2,'DELIVERY',7,'N1');
  check('A: another shelter reporting against the open handover (own need / real need) -> 403, 403', against.status===403&&against2.status===403, `${against.status},${against2.status}`);
  const h=(await stateOf(t['volunteer:V1'])).handovers.find(x=>x.no===2); check('A: the open handover still has only Asha\'s count', h.status==='WAITING'&&!h.receiverReport);
  check('A: the destination shelter reports and the delivery confirms', (await rep(t,'shelter:S1',runId,2,'DELIVERY',20,'N1')).json.response?.status==='CONFIRMED');
  const st=await stateOf(t.coordinator); check('A: Shelter A delivered 20, blanket stock conserved (65)', st.needs.find(x=>x.id==='N1').delivered===20 && total(st)===65, `total ${total(st)}`);
  // other roles
  const t2=await demo(); const r2=await claim(t2,'N1',20); await rep(t2,'coordinator',r2,1,'PICKUP',20); await rep(t2,'volunteer:V1',r2,1,'PICKUP',20);
  check('A: coordinator cannot report a delivery -> 403', (await rep(t2,'coordinator',r2,2,'DELIVERY',20,'N1')).status===403);
  check('A: another volunteer (Ravi) cannot report on Asha\'s run -> 403', (await rep(t2,'volunteer:V2',r2,2,'DELIVERY',20,'N1')).status===403);
  const cross=await call(t['shelter:S1'],'PUT',`/runs/${r2}/handovers/2/report`,{handoverType:'DELIVERY',qty:0,seenVersion:1,needId:'N1'});
  check('A: a token from one session cannot act on another session\'s run', [403,404].includes(cross.status), `status ${cross.status}`);
  check('A: ... and that other session is unchanged', (await stateOf(t2.coordinator)).handovers.filter(x=>x.type==='DELIVERY').length===0);
}
console.log('\n=== B: recovery journey (20 -> 8 + 12) with dispute and recount, through the API ===');
{ const t=await demo(); const runId=await claim(t,'N1',20); const start=total(await stateOf(t.coordinator));
  await rep(t,'coordinator',runId,1,'PICKUP',20); await rep(t,'volunteer:V1',runId,1,'PICKUP',20);
  let st=await stateOf(t['shelter:S1']); const need=st.needs.find(x=>x.id==='N1');
  check('B: Shelter A lowers its request to 8', (await call(t['shelter:S1'],'PATCH','/needs/N1',{requested:8,expectedVersion:need.version})).status===200);
  st=await stateOf(t['volunteer:V1']); check('B: Asha acknowledges the new plan', (await call(t['volunteer:V1'],'POST',`/runs/${runId}/ack`,{instructionVersion:run(st,runId).instructionVersion})).status===200);
  check('B: Asha reports 10', (await rep(t,'volunteer:V1',runId,2,'DELIVERY',10,'N1')).status===200);
  const d=await rep(t,'shelter:S1',runId,2,'DELIVERY',8,'N1'); check('B: Shelter A reports 8 -> DISPUTED, nothing moved', d.json.response?.status==='DISPUTED');
  st=await stateOf(t.coordinator); check('B: during the dispute N1 delivered 0 and Asha still carries 20', st.needs.find(x=>x.id==='N1').delivered===0 && run(st,runId).carried===20 && total(st)===start);
  const rc=await rep(t,'volunteer:V1',runId,2,'DELIVERY',8,'N1'); check('B: Asha recounts 8 -> CONFIRMED', rc.json.response?.status==='CONFIRMED', JSON.stringify(rc.json.response?.status));
  st=await stateOf(t.coordinator); check('B: 8 delivered, 12 still with Asha', st.needs.find(x=>x.id==='N1').delivered===8 && run(st,runId).carried===12);
  const cl=await call(t.coordinator,'POST',`/runs/${runId}/close`,{}); check('B: premature close refused (409)', cl.status===409, `${cl.status} ${cl.json.error?.code??''}`);
  check('B: redirect the 12 to Shelter B', (await call(t.coordinator,'POST',`/runs/${runId}/redirect`,{destination:'N2',expectedVersion:run(st,runId).version})).status===200);
  st=await stateOf(t['volunteer:V1']); await call(t['volunteer:V1'],'POST',`/runs/${runId}/ack`,{instructionVersion:run(st,runId).instructionVersion});
  const snap=frozen(await stateOf(t.coordinator));
  check('B: after the redirect Shelter A can no longer open the next handover (own request / Shelter B\'s) -> 403, 403', (await rep(t,'shelter:S1',runId,3,'DELIVERY',0,'N1')).status===403 && (await rep(t,'shelter:S1',runId,3,'DELIVERY',0,'N2')).status===403);
  check('B: those rejections changed nothing', frozen(await stateOf(t.coordinator))===snap);
  check('B: Shelter B (the new destination) reports 12', (await rep(t,'shelter:S2',runId,3,'DELIVERY',12,'N2')).status===200);
  check('B: Asha reports 12 -> confirmed', (await rep(t,'volunteer:V1',runId,3,'DELIVERY',12,'N2')).json.response?.status==='CONFIRMED');
  check('B: the reconciled delivery closes', (await call(t.coordinator,'POST',`/runs/${runId}/close`,{})).status===200);
  st=await stateOf(t.coordinator); const rr=run(st,runId);
  check('B: A got 8, B got 12, run CLOSED, nothing carried', st.needs.find(x=>x.id==='N1').delivered===8 && st.needs.find(x=>x.id==='N2').delivered===12 && rr.state==='CLOSED' && rr.carried===0, `state ${rr.state}`);
  check('B: blanket stock conserved', total(st)===start, `${total(st)} vs ${start}`);
  console.log('   (stock row keys seen:', Object.keys(st.stock[0]).join(','),')');
}
const failed=results.filter(r=>!r.ok); console.log(`\n{"passed":${results.length-failed.length},"total":${results.length}}`); if(failed.length) process.exitCode=1;
