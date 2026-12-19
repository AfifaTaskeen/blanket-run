import Icon from './Icon.jsx';
import { RedistributionPanel } from './Redistribution.jsx';
import { DisputeCard, NextStep, QtyBar, SlipRecord } from './RunTracker.jsx';
import SyncStatus from './SyncStatus.jsx';
import { Chip, Notice } from './ui.jsx';
import { STEPS, STORY, blanketTotals, describeFor, disputeFor, needOf, reconciliation, runOf } from '../lib/guide.js';
import { destinationName, explainClaimRefusal } from '../lib/runs.js';

// Read-only views of what ONE person sees, built from that person's own GET /state and the same components the app
// uses. Nothing here sends anything: the guide's Next button is the only thing that acts.
const ROLE_NAME = { coordinator: 'Collection centre', shelter: 'Shelter', volunteer: 'Volunteer' };

function RunPart({ state, role }) {
  const run = runOf(state);
  if (!run) return <p className="muted">No delivery exists yet.</p>;
  const desc = describeFor(state);
  return (
    <div className="gview__run">
      <NextStep run={run} desc={desc} viewerRole={role} />
      <DisputeCard summary={disputeFor(state)} />
      <section className="block" aria-label="Where every item is">
        <h3 className="gview__sub">Where every item is</h3>
        <QtyBar run={run} />
      </section>
    </div>
  );
}

function Board({ state }) {
  const needs = (state.needs ?? []).filter((n) => n.itemType === 'BLANKET');
  return (
    <div className="gtable">
      <h3 className="gview__sub">Blanket requests</h3>
      <table>
        <thead>
          <tr><th scope="col">Shelter</th><th scope="col">Asked</th><th scope="col">On the way</th><th scope="col">Delivered</th><th scope="col">Still open</th></tr>
        </thead>
        <tbody>
          {needs.map((n) => (
            <tr key={n.id}>
              <th scope="row">{n.shelterName}</th>
              <td className="num">{n.requested}</td>
              <td className="num">{n.incoming}</td>
              <td className="num">{n.delivered}</td>
              <td className="num">{Math.max(n.openNeed, 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stock({ state }) {
  const lines = (state.stock ?? []).filter((s) => s.itemType === 'BLANKET');
  const t = blanketTotals(state);
  return (
    <div className="gtable">
      <h3 className="gview__sub">Blanket stock</h3>
      <table>
        <thead>
          <tr><th scope="col">Centre</th><th scope="col">On shelf</th><th scope="col">Reserved</th><th scope="col">Carried</th><th scope="col">Delivered</th></tr>
        </thead>
        <tbody>
          {lines.map((s) => (
            <tr key={s.pointId}>
              <th scope="row">{s.pointName}</th>
              <td className="num">{s.available}</td>
              <td className="num">{s.reserved}</td>
              <td className="num">{s.carried}</td>
              <td className="num">{s.delivered}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">All centres</th>
            <td className="num">{t.available}</td>
            <td className="num">{t.reserved}</td>
            <td className="num">{t.carried}</td>
            <td className="num">{t.delivered}</td>
          </tr>
        </tfoot>
      </table>
      <p className="muted">
        {t.received} received = {t.available} on shelf + {t.reserved} reserved + {t.carried} carried by volunteers + {t.delivered} delivered. Every blanket is in exactly one column.
      </p>
    </div>
  );
}

function Refusal({ step, outcome, state, memo }) {
  if (!outcome || outcome.status !== 'refused') return <p className="muted">Nothing was refused.</p>;
  if (step.id === 'refused') {
    const { title, body } = explainClaimRefusal({ code: outcome.code, message: outcome.message }, memo.ravisSeen ?? needOf(state, STORY.need) ?? { id: STORY.need, shelterName: 'Shelter A', itemType: 'BLANKET', requested: STORY.ask }, needOf(state, STORY.need));
    return <Notice tone="block" title={title}>{body}</Notice>;
  }
  return <Notice tone="block" title="The ledger said no.">{outcome.message}</Notice>;
}

function Advice({ state }) {
  const run = runOf(state);
  if (!run) return null;
  const desc = describeFor(state);
  return <RedistributionPanel run={run} needs={state.needs} handovers={state.handovers} desc={desc} redirect={{ busy: false, send: () => {} }} note={null} readOnly />;
}

function Final({ state, memo }) {
  const run = runOf(state);
  const rec = reconciliation(state, memo);
  if (!run || !rec) return null;
  const parts = rec.byShelter.map((s) => `${s.qty} to ${s.shelter}`).join(' + ');
  const t = rec.totals;
  return (
    <section className="gfinal" aria-label="Final reconciliation">
      <h3 className="gview__sub">Final reconciliation</h3>
      <p className="gfinal__line num"><strong>Claimed {rec.claimed}</strong> = {parts} = <strong>delivered {rec.delivered}</strong></p>
      <p className="gfinal__line num">
        <strong>Stock {t.received}</strong> before and after = {t.available} on the shelf + {t.delivered} delivered
      </p>
      <p className="muted">Nothing was written off and nothing was guessed. {rec.closed ? 'The delivery is closed.' : ''}</p>
      <SlipRecord run={run} destination={destinationName(run, state.needs)} />
    </section>
  );
}

// One person's screen. `parts` chooses what to show for this step.
export function RoleView({ parts, state, step, outcomes, memo, link }) {
  if (!state) return null;
  const role = state.you.role;
  const has = (p) => parts.includes(p);
  return (
    <section className="gview" aria-label={`${state.you.name}'s screen`}>
      <header className="gview__head">
        <h3>
          {state.you.name}
          <span className="sr-only">, {ROLE_NAME[role]}</span>
        </h3>
        <span className="gview__role">{ROLE_NAME[role]}</span>
      </header>
      {has('sync') && <SyncStatus link={link} />}
      {has('refusal') && <Refusal step={step} outcome={outcomes[0]} state={state} memo={memo} />}
      {has('run') && <RunPart state={state} role={role} />}
      {has('advice') && <Advice state={state} />}
      {has('board') && <Board state={state} />}
      {has('stock') && <Stock state={state} />}
      {has('final') && <Final state={state} memo={memo} />}
    </section>
  );
}

// What the server confirmed, as a checklist. Each line is a claim; "got" is what the server actually said.
export function Checks({ checks }) {
  if (!checks.length) return null;
  return (
    <ul className="gchecks" aria-label="What the server confirmed">
      {checks.map((c) => (
        <li key={c.text} className={c.ok ? 'is-ok' : 'is-bad'}>
          <Icon name={c.ok ? 'check' : 'alert'} size={18} />
          <span>
            <span className="sr-only">{c.ok ? 'Confirmed: ' : 'Not confirmed: '}</span>
            {c.text}
            {c.got && <span className="gchecks__got"> {c.got}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

// Where we are in the story: one segment per step after the setup.
// shown: the step on screen (0 = the scene). active: the step being run or stuck, if any (it is drawn blue).
export function Progress({ done, shown, active }) {
  const story = STEPS.slice(1);
  const completed = Math.max(0, done - 1);
  return (
    <div className="gprogress">
      <p className="gprogress__label">
        {done >= STEPS.length ? 'Finished' : shown > 0 ? `Step ${shown} of ${story.length}` : 'Ready to start'}
      </p>
      <ol className="gprogress__dots" aria-label="Steps">
        {story.map((s, i) => (
          <li key={s.id} className={i < completed ? 'is-done' : i === active - 1 && active > 0 ? 'is-current' : ''} aria-current={i === shown - 1 && shown > 0 ? 'step' : undefined}>
            <span className="sr-only">{s.title}{i < completed ? ' (done)' : ''}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export const SimulatedChip = () => (
  <Chip tone="info">
    <Icon name="offline" size={14} /> Simulated connection
  </Chip>
);
