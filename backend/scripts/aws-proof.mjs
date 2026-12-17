// Chunk 2C evidence script. Run by hand against the DEPLOYED stack; it is not part of `npm test`.
//   node scripts/aws-proof.mjs            (needs: PROOF_SDK_DIR, an AWS login for the blanket-run profile)
// It uses fictional data in brand-new demo sessions and prints only counts and codes: never a token.
// Outcomes are kept in separate buckets so different kinds of "no" are never mixed up:
//   ok            the change was saved
//   refused       a business rule said no (409 with a rule code such as NEED_TOO_LOW)
//   db_conflict   the store gave up after its bounded retries (409 CONFLICT_RETRY): real DynamoDB contention
//   apigw_429     API Gateway's own throttle answered (body {"message":"Too Many Requests"}); never reached us
//   lambda_429    Lambda's concurrency limit refused the direct invoke
//   other         anything else (listed)
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const PROFILE = 'blanket-run';
const REGION = 'ap-south-1';
const STACK = 'blanket-run';
const FUNCTION = 'blanket-run-api';
const LOG_GROUP = '/aws/lambda/blanket-run-api';
const OUT = process.env.PROOF_OUT; // where to write the JSON summary
const WAIT_MINUTES = Number(process.env.PROOF_WAIT_MINUTES ?? 11);

const aws = (...args) => execFileSync('aws', [...args, '--profile', PROFILE, '--region', REGION], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- setup ----------
const outputs = JSON.parse(aws('cloudformation', 'describe-stacks', '--stack-name', STACK, '--query', 'Stacks[0].Outputs', '--output', 'json'));
const API = outputs.find((o) => o.OutputKey === 'ApiUrl').OutputValue;
const creds = JSON.parse(execFileSync('aws', ['configure', 'export-credentials', '--profile', PROFILE, '--format', 'process'], { encoding: 'utf8' }));
const sdk = createRequire(join(process.env.PROOF_SDK_DIR, 'x.js'))('@aws-sdk/client-lambda');
const lambda = new sdk.LambdaClient({
  region: REGION,
  credentials: { accessKeyId: creds.AccessKeyId, secretAccessKey: creds.SecretAccessKey, sessionToken: creds.SessionToken },
  maxAttempts: 1, // no hidden SDK retries: a Lambda throttle must show up as one
});

let keyCounter = 0;
const newKey = (tag = 'k') => `${tag}-${Date.now().toString(36)}-${String(++keyCounter).padStart(5, '0')}`;

const bucket = (r) => {
  if (r.transport === 'lambda_429') return 'lambda_429';
  if (r.status === 429 && r.json?.message === 'Too Many Requests') return 'apigw_429';
  if (r.status === 429) return `refused:${r.json?.error?.code}`;
  if (r.json?.ok === true) return 'ok';
  if (r.status === 409 && r.json?.error?.code === 'CONFLICT_RETRY') return 'db_conflict';
  if (r.status === 409 || r.status === 400 || r.status === 403 || r.status === 404 || r.status === 422) return `refused:${r.json?.error?.code ?? r.status}`;
  return `other:${r.status}:${r.json?.error?.code ?? r.transport ?? ''}`;
};
const tally = (rs) => rs.reduce((t, r) => ((t[bucket(r)] = (t[bucket(r)] ?? 0) + 1), t), {});

// A call through the PUBLIC URL (API Gateway in front).
async function api(method, path, { token, body, key, origin } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (origin) headers.origin = origin;
  const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, headers: res.headers, transport: 'http' };
}

// A call that goes straight to the Lambda function, skipping API Gateway (so API throttling cannot hide
// database contention). Same event shape API Gateway would send.
async function direct(method, path, { token, body, key } = {}) {
  const event = {
    version: '2.0',
    rawPath: path,
    requestContext: { http: { method } },
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  try {
    const out = await lambda.send(new sdk.InvokeCommand({ FunctionName: FUNCTION, Payload: Buffer.from(JSON.stringify(event)) }));
    const payload = JSON.parse(Buffer.from(out.Payload).toString('utf8'));
    if (out.FunctionError) return { status: 0, json: null, transport: `function_error:${out.FunctionError}` };
    return { status: payload.statusCode, json: JSON.parse(payload.body), transport: 'lambda' };
  } catch (e) {
    if (e?.name === 'TooManyRequestsException') return { status: 0, json: null, transport: 'lambda_429' };
    return { status: 0, json: null, transport: `invoke_error:${e?.name}` };
  }
}

async function newSession() {
  for (let i = 0; i < 6; i += 1) {
    const r = await api('POST', '/sessions');
    if (r.status === 201) {
      const t = {};
      for (const l of r.json.links) t[l.subject ? `${l.role}:${l.subject}` : l.role] = l.token;
      return { id: r.json.sessionId, t };
    }
    await sleep(1500); // POST /sessions is throttled on purpose (1 per second)
  }
  throw new Error('could not create a session');
}

// Reading state must survive API Gateway's own throttle (a drained bucket answers 429 for a moment).
async function stateOf(token) {
  for (let i = 0; i < 30; i += 1) {
    const r = await api('GET', '/state', { token });
    if (r.status === 200) return r.json;
    await sleep(1000);
  }
  throw new Error('state unavailable (throttled)');
}
function conservation(state) {
  // independent re-check of the inventory rules from what the API returns
  const problems = [];
  for (const s of state.stock) {
    if (s.received !== s.available + s.reserved + s.carried + s.delivered) problems.push(`stock ${s.pointId}/${s.itemType}: buckets do not add up`);
    const runs = state.runs.filter((r) => r.sourcePointId === s.pointId && r.itemType === s.itemType);
    const sum = (f) => runs.reduce((a, r) => a + r[f], 0);
    if (s.reserved !== sum('reserved')) problems.push(`stock ${s.pointId}/${s.itemType}: reserved != runs`);
    if ([s.available, s.reserved, s.carried, s.delivered].some((n) => n < 0)) problems.push(`stock ${s.pointId}/${s.itemType}: negative`);
  }
  for (const n of state.needs) {
    const incoming = state.runs.filter((r) => r.destination === n.id).reduce((a, r) => a + r.reserved + r.carried, 0);
    if (n.incoming !== incoming) problems.push(`need ${n.id}: incoming != runs`);
    if (n.openNeed !== n.requested - n.delivered - n.incoming) problems.push(`need ${n.id}: openNeed wrong`);
  }
  for (const r of state.runs) if (r.claimed !== r.reserved + r.carried + r.delivered + r.returned + r.released) problems.push(`run ${r.id}: claimed != parts`);
  return problems;
}

let lateReplay = null;
const results = { startedAt: new Date().toISOString(), api: 'redacted', phases: {} };
const phase = async (name, fn) => {
  await sleep(6000); // let API Gateway's throttle bucket refill between phases
  log('phase', name);
  try { results.phases[name] = await fn(); } catch (e) { results.phases[name] = { error: `${e?.name}: ${e?.message}`.slice(0, 200) }; }
  log('  ->', JSON.stringify(results.phases[name]).slice(0, 400));
};

// ---------- phases ----------
await phase('journeys_via_public_api', async () => {
  const s = await newSession();
  const rep = (runId, type, tok, no, qty, extra = {}) => api('PUT', `/runs/${runId}/handovers/${no}/report`, { token: tok, key: newKey('r'), body: { handoverType: type, qty, seenVersion: extra.seen ?? 1, ...(extra.needId ? { needId: extra.needId } : {}) } });
  const steps = {};
  // normal: claim 20, pickup 20/20, delivery 20/20, close
  const c = await api('POST', '/runs', { token: s.t['volunteer:V1'], key: newKey('c'), body: { needId: 'N1', sourcePointId: 'P1', qty: 20 } });
  const run = c.json.runId;
  await rep(run, 'PICKUP', s.t.coordinator, 1, 20);
  steps.pickup = (await rep(run, 'PICKUP', s.t['volunteer:V1'], 1, 20)).json.response.status;
  await rep(run, 'DELIVERY', s.t['volunteer:V1'], 2, 20, { needId: 'N1' });
  steps.delivery = (await rep(run, 'DELIVERY', s.t['shelter:S1'], 2, 20, { needId: 'N1' })).json.response.status;
  steps.close = (await api('POST', `/runs/${run}/close`, { token: s.t.coordinator, key: newKey('x'), body: {} })).status;
  const normal = await stateOf(s.t.coordinator);
  // recovery (own session so request N1 still wants 20): carry 15 for N2, N2 drops to 5, 10 are left, redirect them to N1
  const s2 = await newSession();
  const c2 = await api('POST', '/runs', { token: s2.t['volunteer:V2'], key: newKey('c'), body: { needId: 'N2', sourcePointId: 'P2', qty: 15 } });
  const r2 = c2.json.runId;
  await rep(r2, 'PICKUP', s2.t.coordinator, 1, 15);
  await rep(r2, 'PICKUP', s2.t['volunteer:V2'], 1, 15);
  const need2 = (await stateOf(s2.t['shelter:S2'])).needs.find((n) => n.id === 'N2');
  steps.needLowered = (await api('PATCH', '/needs/N2', { token: s2.t['shelter:S2'], key: newKey('n'), body: { requested: 5, expectedVersion: need2.version } })).status;
  const stale = await rep(r2, 'DELIVERY', s2.t['volunteer:V2'], 2, 5, { needId: 'N2', seen: 1 });
  steps.staleFlag = stale.json.response.staleInstruction;
  await rep(r2, 'DELIVERY', s2.t['shelter:S2'], 2, 5, { needId: 'N2', seen: 2 });
  steps.closeRefused = (await api('POST', `/runs/${r2}/close`, { token: s2.t.coordinator, key: newKey('x'), body: {} })).json.error.code;
  const run2 = (await stateOf(s2.t.coordinator)).runs.find((r) => r.id === r2);
  steps.redirect = (await api('POST', `/runs/${r2}/redirect`, { token: s2.t.coordinator, key: newKey('d'), body: { destination: 'N1', expectedVersion: run2.version } })).status;
  const mid = await stateOf(s2.t.coordinator);
  steps.carriedAfterRedirect = mid.runs.find((r) => r.id === r2).carried;
  return { steps, conservationProblems: conservation(normal).concat(conservation(mid)) };
});

await phase('auth_and_isolation', async () => {
  const a = await newSession();
  const b = await newSession();
  const claimB = await api('POST', '/runs', { token: b.t['volunteer:V1'], key: newKey('c'), body: { needId: 'N1', sourcePointId: 'P1', qty: 5 } });
  const out = {};
  out.noToken = (await api('GET', '/state')).status;
  out.garbageToken = (await api('GET', '/state', { token: 'br_' + 'A'.repeat(43) })).status;
  out.crossSessionAck = (await api('POST', `/runs/${claimB.json.runId}/ack`, { token: a.t['volunteer:V1'], key: newKey('a'), body: { instructionVersion: 1 } })).status;
  out.shelterIntake = (await api('POST', '/intake', { token: a.t['shelter:S1'], key: newKey('i'), body: { pointId: 'P1', itemType: 'BLANKET', qty: 1 } })).status;
  out.volunteerClose = (await api('POST', `/runs/${claimB.json.runId}/close`, { token: b.t['volunteer:V1'], key: newKey('x'), body: {} })).status;
  out.otherShelterNeed = (await api('PATCH', '/needs/N2', { token: a.t['shelter:S1'], key: newKey('n'), body: { requested: 3, expectedVersion: 1 } })).status;
  out.otherVolunteerRun = (await api('POST', `/runs/${claimB.json.runId}/ack`, { token: b.t['volunteer:V2'], key: newKey('a'), body: { instructionVersion: 1 } })).status;
  out.malformed = (await api('POST', '/runs', { token: a.t['volunteer:V1'], key: newKey('c'), body: { needId: 'N1', sourcePointId: 'P1', qty: 0 } })).status;
  out.sessionBUntouched = (await stateOf(b.t.coordinator)).runs[0].state;
  return out;
});

await phase('cors_and_headers', async () => {
  const s = await newSession();
  const origins = { localhost: 'http://localhost:5173', amplify: 'https://main.d3ig1lnzdszht3.amplifyapp.com', evil: 'https://evil.example' };
  const out = {};
  for (const [name, origin] of Object.entries(origins)) {
    for (const [method, path] of [['PATCH', '/needs/N1'], ['PUT', '/runs/run-aaaaaaaaaaaa/handovers/1/report'], ['POST', '/runs']]) {
      const res = await fetch(`${API}${path}`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type,idempotency-key' } });
      out[`${name} preflight ${method}`] = { status: res.status, allowOrigin: res.headers.get('access-control-allow-origin') ?? null, headersOk: (res.headers.get('access-control-allow-headers') ?? '').includes('idempotency-key') };
    }
    const g = await api('GET', '/state', { token: s.t.coordinator, origin });
    out[`${name} real GET`] = { status: g.status, allowOrigin: g.headers.get('access-control-allow-origin') ?? null };
  }
  return out;
});

async function hotClaims(label, plan, send) {
  const s = await newSession();
  const before = await stateOf(s.t.coordinator);
  const keys = plan.map(() => newKey('h')); // one key per intended claim, reused on every resend (safe: idempotent)
  const fire = (i) => send('POST', '/runs', { token: s.t[plan[i].who], key: keys[i], body: plan[i].body });
  const t0 = Date.now();
  let pending = plan.map((_, i) => i);
  const first = await Promise.all(pending.map(fire));
  const wallClockFirstPassMs = Date.now() - t0;
  const firstPass = tally(first);
  const final = new Array(plan.length);
  const throttledSeen = { lambda_429: 0, apigw_429: 0, db_conflict: 0 };
  const settle = (i, r) => { const b = bucket(r); if (b in throttledSeen) { throttledSeen[b] += 1; return false; } final[i] = r; return true; };
  pending = pending.filter((i) => !settle(i, first[i]));
  let rounds = 0;
  while (pending.length && rounds < 40) {
    rounds += 1;
    await sleep(1200);
    const rs = await Promise.all(pending.map(fire)); // all still-waiting requests at once, same keys
    pending = pending.filter((i, k) => !settle(i, rs[k]));
  }
  const after = await stateOf(s.t.coordinator);
  return {
    label, requests: plan.length, wallClockFirstPassMs, firstPassOutcomes: firstPass,
    resendRounds: rounds, throttledResponsesSeenDuringResends: throttledSeen, stillUnansweredAtEnd: pending.length,
    finalOutcomes: tally(final.filter(Boolean)), runsCreated: after.runs.length, claimedTotal: after.runs.reduce((a, r) => a + r.claimed, 0),
    conservationProblems: conservation(after),
    stockBefore: before.stock.map((x) => `${x.pointId}/${x.itemType}:${x.available}`),
    stockAfter: after.stock.map((x) => `${x.pointId}/${x.itemType}: avail ${x.available} res ${x.reserved}`),
    needsAfter: after.needs.map((n) => `${n.id}: open ${n.openNeed} incoming ${n.incoming}`),
  };
}
const single = Array.from({ length: 100 }, (_, i) => ({ who: i % 2 ? 'volunteer:V1' : 'volunteer:V2', body: { needId: 'N1', sourcePointId: 'P1', qty: 1 } }));
const mixed = Array.from({ length: 100 }, (_, i) => ({ who: i % 2 ? 'volunteer:V1' : 'volunteer:V2', body: i % 2 ? { needId: 'N1', sourcePointId: 'P1', qty: 1 } : { needId: 'N2', sourcePointId: 'P2', qty: 1 } }));

await phase('claims_100_direct_to_lambda_single_hot_item', () => hotClaims('need N1 wants 20; stock P1 has 40; 100 claims of 1', single, direct));
await sleep(3000);
await phase('claims_100_direct_to_lambda_two_hot_pairs', () => hotClaims('N1 wants 20 and N2 wants 15 (35 can win); 100 claims of 1', mixed, direct));
await sleep(3000);
await phase('claims_100_via_public_api_gateway', () => hotClaims('same as the first, but through API Gateway (throttled)', single, api));

await phase('duplicates_and_lost_response', async () => {
  const s = await newSession();
  const body = { needId: 'N1', sourcePointId: 'P1', qty: 5 };
  const sameKey = newKey('dup');
  const parallel = await Promise.all(Array.from({ length: 20 }, () => direct('POST', '/runs', { token: s.t['volunteer:V1'], key: sameKey, body })));
  const runs1 = (await stateOf(s.t.coordinator)).runs;
  // "lost response": the caller never saw the answer; it sends the same request again
  const lostKey = newKey('lost');
  await api('POST', '/runs', { token: s.t['volunteer:V2'], key: lostKey, body });
  const retry = await api('POST', '/runs', { token: s.t['volunteer:V2'], key: lostKey, body });
  const mismatch = await api('POST', '/runs', { token: s.t['volunteer:V2'], key: lostKey, body: { ...body, qty: 6 } });
  const runs2 = (await stateOf(s.t.coordinator)).runs;
  lateReplay = { token: s.t['volunteer:V2'], key: lostKey, body, at: Date.now(), runIdCount: runs2.length }; // kept in memory only
  return { twentyParallelSameKey: tally(parallel), replayedCount: parallel.filter((r) => r.json?.replayed).length, runsAfter20Parallel: runs1.length, retryReplayed: retry.json?.replayed, retryStatus: retry.status, mismatchStatus: mismatch.status, runsAfterLostResponse: runs2.length, conservationProblems: conservation(await stateOf(s.t.coordinator)) };
});

await phase('api_gateway_throttle_burst', async () => {
  const s = await newSession();
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 100 }, () => api('GET', '/state', { token: s.t.coordinator })));
  const sample429 = rs.find((r) => r.status === 429);
  return { requests: 100, wallClockMs: Date.now() - t0, statuses: rs.reduce((t, r) => ((t[r.status] = (t[r.status] ?? 0) + 1), t), {}), body429: sample429 ? sample429.json : null };
});

// Eleven minutes after the lost-response request: DynamoDB's own transaction token would be gone by now.
await phase(`replay_after_${WAIT_MINUTES}_minutes`, async () => {
  const L = lateReplay;
  const wait = L.at + WAIT_MINUTES * 60_000 - Date.now();
  if (wait > 0) { log('waiting', Math.round(wait / 1000), 's'); await sleep(wait); }
  const late = await api('POST', '/runs', { token: L.token, key: L.key, body: L.body });
  const runs = (await stateOf(L.token)).runs;
  return { minutesSinceFirst: Math.round((Date.now() - L.at) / 60000), status: late.status, replayed: late.json?.replayed, runsStill: runs.length, runsBefore: L.runIdCount > 0 ? '(see duplicates phase)' : null };
});

await phase('cloudwatch_logs_summary', async () => {
  const start = new Date(results.startedAt).getTime();
  const events = [];
  let token;
  do {
    const args = ['logs', 'filter-log-events', '--log-group-name', LOG_GROUP, '--start-time', String(start), '--output', 'json'];
    if (token) args.push('--next-token', token);
    const page = JSON.parse(aws(...args));
    events.push(...page.events);
    token = page.nextToken;
  } while (token);
  const msgs = events.map((e) => e.message);
  const num = (re, m) => Number(re.exec(m)?.[1]);
  const reports = msgs.filter((m) => m.startsWith('REPORT'));
  const durations = reports.map((m) => num(/Duration: ([\d.]+) ms/, m)).sort((a, b) => a - b);
  const inits = reports.map((m) => num(/Init Duration: ([\d.]+) ms/, m)).filter(Number.isFinite);
  const pct = (p) => durations[Math.min(durations.length - 1, Math.floor(durations.length * p))];
  const writes = msgs.map((m) => { const i = m.indexOf('{"evt":"write"'); try { return i >= 0 ? JSON.parse(m.slice(i)) : null; } catch { return null; } }).filter(Boolean);
  const hist = (f) => writes.reduce((t, w) => ((t[f(w)] = (t[f(w)] ?? 0) + 1), t), {});
  return {
    invocations: reports.length,
    durationMs: { p50: pct(0.5), p95: pct(0.95), max: durations.at(-1) },
    coldStarts: inits.length, initMs: inits.length ? { max: Math.max(...inits), avg: Math.round(inits.reduce((a, b) => a + b, 0) / inits.length) } : null,
    maxMemoryUsedMB: Math.max(...reports.map((m) => num(/Max Memory Used: (\d+) MB/, m))),
    timeouts: msgs.filter((m) => /Task timed out/.test(m)).length,
    unhandledErrors: msgs.filter((m) => /request failed/.test(m)).length,
    writesLogged: writes.length,
    attemptsHistogram: hist((w) => w.attempts),
    requestsThatMetAConflict: writes.filter((w) => w.conflicts > 0).length,
    totalConflictRetries: writes.reduce((a, w) => a + (w.conflicts ?? 0), 0),
    transientRetries: writes.reduce((a, w) => a + (w.transient ?? 0), 0),
    storeGaveUp: writes.filter((w) => w.code === 'CONFLICT_RETRY').length,
  };
});

results.finishedAt = new Date().toISOString();
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));
log('done');
