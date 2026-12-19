import { useEffect, useRef, useState } from 'react';
import { Button, Field, Notice, Stepper } from './ui.jsx';
import { useAction } from '../lib/ledger.jsx';
import * as cmd from '../lib/commands.js';
import { explainClaimRefusal, itemWord, sideOf } from '../lib/runs.js';
import { placementFor } from '../lib/redistribute.js';
import { RedistributionPanel } from './Redistribution.jsx';

// How the result of a change is shown: busy-retrying, refused (the server's own words), waiting, or done.
// A change that is waiting is also listed, with its state and buttons, in the Sync strip at the top of the workspace.
export function ActionNote({ action, doneText }) {
  if (action.retrying) return <Notice tone="info" title={action.retrying} />;
  if (action.queued) {
    return action.queued.kind === 'report' ? (
      <Notice tone="info" title="Saved on this device.">
        It is sent by itself as soon as it can be. Nothing is recorded until the server confirms it. Its state is shown under Sync, above.
      </Notice>
    ) : (
      <Notice tone="info" title="Not confirmed yet.">
        We could not tell whether this went through. It is kept on this device and sent again as the same request, so it cannot be applied twice. Its state is shown under Sync, above.
      </Notice>
    );
  }
  if (action.error) {
    const e = action.error;
    return (
      <Notice tone="block" title={e.code === 'OFFLINE' ? 'You are offline.' : e.status === 409 ? 'The ledger said no.' : 'That did not go through.'}>
        {e.message}
      </Notice>
    );
  }
  if (action.ok && doneText) return <Notice tone="go" title={doneText} />;
  return null;
}

function useCount(initial = '') {
  const [text, setText] = useState(String(initial));
  const [touched, setTouched] = useState(false);
  return { text, setText: (v) => { setText(v); setTouched(true); }, touched, reset: (v = '') => { setText(String(v)); setTouched(false); } };
}

// ---- Handover count: each side counts on its own, so we never show the other side's number first ----
export function CountForm({ run, plan, role }) {
  const side = sideOf(role, plan.type);
  const action = useAction();
  const mine = plan.handover?.[`${side}Report`];
  const other = plan.handover?.[side === 'giver' ? 'receiverReport' : 'giverReport'];
  const count = useCount(mine?.qty ?? '');
  useEffect(() => count.reset(mine?.qty ?? ''), [mine?.qty, plan.no]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!side) return null;

  const verb = { PICKUP: side === 'giver' ? 'hand over' : 'collect', DELIVERY: side === 'giver' ? 'hand over' : 'receive', RETURN: side === 'giver' ? 'hand back' : 'receive back' }[plan.type];
  const word = itemWord(run.itemType);
  const problem = count.touched ? cmd.checkCount(count.text) : null;
  const disputed = plan.handover?.status === 'DISPUTED';

  async function submit(e) {
    e.preventDefault();
    const bad = cmd.checkCount(count.text);
    if (bad) return count.setText(count.text);
    const qty = Number(count.text);
    // A count may wait on this device if the connection is down. Its request (quantity, plan version, count time) is fixed now.
    await action.send(cmd.reportCount(run, plan, qty), { kind: 'report', label: cmd.reportLabel(plan, qty, run.itemType), ref: { runId: run.id, no: plan.no } });
  }

  return (
    <form className="panel form" onSubmit={submit} noValidate>
      <h3>{disputed ? 'Recount and report again' : mine ? 'Your count' : `Count what you ${verb}`}</h3>
      {other && !mine && <p className="muted">The other side has already reported. Count first; their number is shown only after yours.</p>}
      {other && mine && !disputed && <p className="muted">The other side has reported too.</p>}
      {mine && !other && <p className="muted">You reported {mine.qty}. Waiting for the other side. You can still correct it.</p>}
      <Field label={`How many ${word} did you ${verb}?`} error={problem} hint={disputed ? 'Count them again, then report what you find.' : "Count them; don't guess."}>
        {(a) => <Stepper {...a} value={count.text} onChange={count.setText} label={word} />}
      </Field>
      <Button variant="primary" size="block" busy={action.busy} type="submit">
        {disputed ? 'Report recount' : mine ? 'Correct my count' : 'Report my count'}
      </Button>
      <ActionNote action={action} doneText="Count recorded." />
    </form>
  );
}

// ---- Volunteer: confirm a changed plan ----
export function AckBar({ run, headline, extra }) {
  const action = useAction();
  if (run.ackedVersion >= run.instructionVersion) return null;
  return (
    <section className="panel panel--exception" aria-label="Plan changed">
      <h3>Your instructions now say</h3>
      <p className="instruction">{headline}</p>
      {extra && <p className="instruction__extra">{extra}</p>}
      <Button variant="primary" size="block" busy={action.busy} onClick={() => action.send(cmd.acknowledge(run))}>
        Got it
      </Button>
      <ActionNote action={action} />
    </section>
  );
}

// ---- Coordinator: record donated items ----
export function IntakeForm({ points }) {
  const action = useAction();
  const [pointId, setPointId] = useState(points[0]?.id ?? '');
  const [itemType, setItemType] = useState('BLANKET');
  const count = useCount('10');
  const problem = count.touched ? cmd.checkCount(count.text, { min: 1 }) : null;
  async function submit(e) {
    e.preventDefault();
    if (cmd.checkCount(count.text, { min: 1 })) return count.setText(count.text);
    const ok = await action.send(cmd.intake({ pointId, itemType, qty: Number(count.text) }));
    if (ok) count.reset('10');
  }
  return (
    <form className="panel form form--row" onSubmit={submit} noValidate>
      <h2 className="panel__title">Record a donation</h2>
      <Field label="Collection centre">{(a) => <select {...a} className="input" value={pointId} onChange={(e) => setPointId(e.target.value)}>{points.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
      <Field label="Item">{(a) => <select {...a} className="input" value={itemType} onChange={(e) => setItemType(e.target.value)}><option value="BLANKET">Blankets</option><option value="JACKET">Jackets</option></select>}</Field>
      <Field label="Quantity received" error={problem}>{(a) => <Stepper {...a} value={count.text} onChange={count.setText} min={1} label="quantity" />}</Field>
      <Button variant="primary" busy={action.busy} type="submit" icon="plus">Add to stock</Button>
      <ActionNote action={action} doneText="Stock updated." />
    </form>
  );
}

// ---- Shelter: change a request ----
export function NeedForm({ need, onClose }) {
  const action = useAction();
  const count = useCount(need.requested);
  const problem = count.touched ? cmd.checkCount(count.text) : null;
  async function submit(e) {
    e.preventDefault();
    if (cmd.checkCount(count.text)) return count.setText(count.text);
    const ok = await action.send(cmd.changeNeed(need, Number(count.text)));
    if (ok) onClose();
  }
  return (
    <form className="inline-form form" onSubmit={submit} noValidate>
      <Field label={`New number of ${itemWord(need.itemType)} you need`} error={problem} hint={need.incoming > 0 ? `${need.incoming} are already on their way. Volunteers will be told if the plan changes.` : undefined}>
        {(a) => <Stepper {...a} value={count.text} onChange={count.setText} label={itemWord(need.itemType)} />}
      </Field>
      <div className="form__buttons">
        <Button variant="primary" busy={action.busy} type="submit">Save request</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      <ActionNote action={action} />
    </form>
  );
}

// ---- Volunteer: why a claim was refused ----
// Lives on the page, not inside the request card: a refused claim usually means the board just changed, and the card
// (with its form) may be gone after the refresh. It takes focus so keyboard and screen-reader users hear it.
export function ClaimRefusal({ refusal, needs, onDismiss }) {
  const box = useRef(null);
  useEffect(() => {
    const alert = box.current?.querySelector('[role=alert]');
    if (alert) {
      alert.tabIndex = -1;
      alert.focus();
    }
  }, [refusal]);
  const { title, body } = explainClaimRefusal(refusal.error, refusal.before, needs.find((n) => n.id === refusal.before.id) ?? null);
  return (
    <div ref={box} className="claim-refusal">
      <Notice tone="block" title={title} action={<Button variant="ghost" onClick={onDismiss}>Dismiss</Button>}>{body}</Notice>
    </div>
  );
}

// ---- Volunteer: claim a delivery ----
export function ClaimForm({ need, stock, onClose, onClaimed, onRefused }) {
  const seen = useRef(need); // the request as the volunteer saw it when they pressed Claim
  const action = useAction({ onError: (error) => onRefused?.(error, seen.current) });
  const options = stock.filter((s) => s.itemType === need.itemType && s.available > 0);
  const [pointId, setPointId] = useState(options[0]?.pointId ?? '');
  const chosen = options.find((s) => s.pointId === pointId);
  const max = Math.max(1, Math.min(need.openNeed, chosen?.available ?? 0));
  const count = useCount(Math.min(max, 10));
  const problem = count.touched ? cmd.checkCount(count.text, { min: 1, max }) : null;

  if (options.length === 0) return <Notice tone="info" title="No stock available.">No collection centre has any of these right now.</Notice>;

  async function submit(e) {
    e.preventDefault();
    if (cmd.checkCount(count.text, { min: 1, max })) return count.setText(count.text);
    seen.current = need;
    const qty = Number(count.text);
    const result = await action.send(cmd.claim({ needId: need.id, sourcePointId: pointId, qty }), { label: `Claim ${qty} ${itemWord(need.itemType, qty)} for ${need.shelterName}` });
    if (result) onClaimed(result.runId);
  }
  return (
    <form className="inline-form form" onSubmit={submit} noValidate>
      <fieldset className="choice">
        <legend>Collect from</legend>
        {options.map((s) => (
          <label key={s.pointId} className={`choice__item ${s.pointId === pointId ? 'is-on' : ''}`}>
            <input type="radio" name="point" checked={s.pointId === pointId} onChange={() => { setPointId(s.pointId); count.reset(Math.min(need.openNeed, s.available, 10)); }} />
            <span>{s.pointName}</span>
            <span className="num muted">{s.available} available</span>
          </label>
        ))}
      </fieldset>
      <Field label="How many will you carry?" error={problem} hint={`Up to ${max}. ${need.shelterName} still needs ${Math.max(need.openNeed, 0)}.`}>
        {(a) => <Stepper {...a} value={count.text} onChange={count.setText} min={1} max={max} label="quantity" />}
      </Field>
      <div className="form__buttons">
        <Button variant="primary" busy={action.busy} type="submit">Claim this delivery</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      <ActionNote action={action} />
    </form>
  );
}

// ---- Coordinator: act on one delivery ----
export function CoordinatorRunActions({ run, needs, handovers, desc }) {
  const release = useAction();
  const redirect = useAction();
  const closer = useAction();
  const [qty, setQty] = useState(String(run.reserved));
  const [destination, setDestination] = useState('');
  useEffect(() => setQty(String(run.reserved)), [run.reserved]);

  const canRelease = run.reserved > 0;
  const canRedirect = run.carried > 0 && run.reserved === 0 && run.openHandoverNo == null;
  const targets = needs.filter((n) => n.itemType === run.itemType && n.id !== run.destination && n.openNeed >= run.carried);
  const toCollectionOk = run.destination !== 'COLLECTION';
  const hasAdvice = Boolean(placementFor(run, desc)); // the recommendation panel shows the redirect result when it is on screen

  return (
    <div className="actions">
      <RedistributionPanel
        run={run}
        needs={needs}
        handovers={handovers}
        desc={desc}
        redirect={redirect}
        note={<ActionNote action={redirect} doneText="Redirected. The volunteer must confirm the new plan." />}
      />
      {canRedirect && (
        <section className="panel">
          <h3>{hasAdvice ? 'Or choose a destination yourself' : `Send ${run.carried} ${itemWord(run.itemType, run.carried)} somewhere else`}</h3>
          <fieldset className="choice">
            <legend className="sr-only">Destination</legend>
            {targets.map((n) => (
              <label key={n.id} className={`choice__item ${destination === n.id ? 'is-on' : ''}`}>
                <input type="radio" name="dest" checked={destination === n.id} onChange={() => setDestination(n.id)} />
                <span>{n.shelterName}</span>
                <span className="num muted">needs {n.openNeed}</span>
              </label>
            ))}
            {toCollectionOk && (
              <label className={`choice__item ${destination === 'COLLECTION' ? 'is-on' : ''}`}>
                <input type="radio" name="dest" checked={destination === 'COLLECTION'} onChange={() => setDestination('COLLECTION')} />
                <span>Back to {run.sourcePointName}</span>
                <span className="muted">order a return</span>
              </label>
            )}
          </fieldset>
          <Button variant="primary" busy={redirect.busy} disabled={!destination} onClick={() => redirect.send(cmd.redirect(run, destination))}>
            Redirect
          </Button>
          {!hasAdvice && <ActionNote action={redirect} doneText="Redirected. The volunteer must confirm the new plan." />}
        </section>
      )}

      {canRelease && (
        <section className="panel">
          <h3>Release reserved items</h3>
          <p className="muted">Hands items not yet picked up back to the shelf.</p>
          <Field label="How many?">{(a) => <Stepper {...a} value={qty} onChange={setQty} min={1} max={run.reserved} label="quantity" />}</Field>
          <Button variant="outline" busy={release.busy} onClick={() => release.send(cmd.release(run, Number(qty)))}>Release to stock</Button>
          <ActionNote action={release} doneText="Released." />
        </section>
      )}

      <section className="panel">
        <h3>Close this delivery</h3>
        <p className="muted">{desc.stage === 'ready' ? 'Everything is accounted for.' : 'The ledger refuses to close until every item is accounted for.'}</p>
        <Button variant={desc.stage === 'ready' ? 'primary' : 'outline'} busy={closer.busy} onClick={() => closer.send(cmd.close(run))}>Close delivery</Button>
        <ActionNote action={closer} doneText="Closed." />
      </section>
    </div>
  );
}
