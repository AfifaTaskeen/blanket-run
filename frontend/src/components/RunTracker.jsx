import Icon from './Icon.jsx';
import { Chip } from './ui.jsx';
import { SEGMENTS, itemWord, timelineOf, volunteerWords } from '../lib/runs.js';

// The signature view: where every item of a delivery is RIGHT NOW. One bar, always as long as the claim.
// If any part of it is yellow, a person still has items in their hands and the delivery cannot close.
export function QtyBar({ run }) {
  const b = run.balance;
  const parts = SEGMENTS.map(([key, label, kind]) => ({ key, label, kind, qty: b[key] })).filter((p) => p.qty > 0);
  return (
    <div className="qtybar">
      <div className="qtybar__track" role="img" aria-label={`Of ${b.claimed} claimed: ${SEGMENTS.map(([k, l]) => `${b[k]} ${l.toLowerCase()}`).join(', ')}.`}>
        {parts.map((p) => (
          <span key={p.key} className={`qtybar__seg qtybar__seg--${p.kind}`} style={{ flexGrow: p.qty }} title={`${p.label}: ${p.qty}`}>
            <span className="num">{p.qty}</span>
          </span>
        ))}
      </div>
      <ul className="qtybar__legend">
        {SEGMENTS.map(([key, label, kind]) => (
          <li key={key} className={b[key] === 0 ? 'is-zero' : ''}>
            <span className={`swatch swatch--${kind}`} aria-hidden="true" />
            <span>{label}</span>
            <strong className="num">{b[key]}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The same bar without the legend, for lists.
export function MiniBar({ run }) {
  const b = run.balance;
  return (
    <div className="minibar" role="img" aria-label={`${b.delivered + b.returned + b.released} of ${b.claimed} settled, ${b.carried} with the volunteer, ${b.reserved} waiting at the centre`}>
      {SEGMENTS.filter(([k]) => b[k] > 0).map(([k, label, kind]) => (
        <span key={k} className={`qtybar__seg qtybar__seg--${kind}`} style={{ flexGrow: b[k] }} />
      ))}
    </div>
  );
}

const TIMELINE_ICON = { done: 'check', wait: 'clock', block: 'alert', exception: 'alert' };

export function Timeline({ run, handovers, needs }) {
  const events = timelineOf(run, handovers, needs);
  return (
    <ol className="timeline" aria-label="What has happened">
      {events.map((e) => (
        <li key={e.key} className={`timeline__item timeline__item--${e.state}`}>
          <span className="timeline__dot">
            <Icon name={TIMELINE_ICON[e.state]} size={14} />
          </span>
          <div>
            <p className="timeline__title">{e.title}</p>
            <p className="timeline__detail">{e.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

// The answer to "what should happen next?" in one place: who, what, and why it is blocked.
export function NextStep({ run, desc, viewerRole }) {
  if (viewerRole === 'volunteer' && desc.stage === 'unacknowledged') {
    desc = { ...desc, headline: 'Confirm the new plan before you continue', detail: 'Your instructions changed after you last looked. Read them below, then tap Got it.' };
  }
  const words = viewerRole === 'volunteer' ? volunteerWords(desc, run) : null; // second person, with the surplus spelled out
  if (words) desc = { ...desc, ...words };
  const showWhy = viewerRole === 'coordinator';
  const mine = desc.owner === viewerRole || desc.owner === 'both';
  const tone = desc.tone === 'block' ? 'block' : desc.tone === 'exception' ? 'exception' : desc.tone === 'done' ? 'go' : mine ? 'mine' : 'neutral';
  return (
    <section className={`next next--${tone}`} aria-labelledby={`next-${run.id}`}>
      <p className="next__label">{desc.tone === 'done' ? 'Finished' : mine ? 'Your move' : 'Waiting'}</p>
      <h2 id={`next-${run.id}`}>{desc.headline}</h2>
      <p>{desc.detail}</p>
      {showWhy && desc.tone !== 'done' && desc.blockers.length > 0 && (
        <div className="next__why">
          <p className="next__why-title">
            <Icon name="lock" size={16} /> Cannot close yet
          </p>
          <ul>
            {desc.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// A dispute, laid out: who counted what, how far apart, and that nothing has moved. It renders only when BOTH
// sides have reported (disputeSummary returns null otherwise), so it cannot show a lone count.
export function DisputeCard({ summary }) {
  if (!summary) return null;
  const { rows, diff, exceeds, why, nothingMoved, canRecount, recountBy } = summary;
  return (
    <section className="dispute" aria-labelledby="dispute-h">
      <h3 id="dispute-h">What each side counted</h3>
      <dl className="dispute__rows">
        {rows.map((r) => (
          <div key={r.side} className="dispute__row">
            <dt>
              <strong>{r.who}</strong>{r.you ? ' (you)' : ''}
              <span className="muted"> {r.did}</span>
            </dt>
            <dd className="num">{r.qty}</dd>
          </div>
        ))}
        {!exceeds && (
          <div className="dispute__row dispute__row--diff">
            <dt>Difference</dt>
            <dd className="num">{diff}</dd>
          </div>
        )}
      </dl>
      <p>{why} {nothingMoved}</p>
      {!canRecount && <p className="muted">Waiting for {recountBy.join(' and ')} to recount.</p>}
    </section>
  );
}

// The accountability record. Kept, but quiet: it is the paper trail, not the interface.
export function SlipRecord({ run, destination }) {
  const b = run.balance;
  const rows = [
    ['Claimed', b.claimed],
    ['Delivered to a shelter', b.delivered],
    ['Returned to a centre', b.returned],
    ['Released back to stock', b.released],
    ['Reserved, not yet picked up', b.reserved],
    ['Still with the volunteer', b.carried],
  ];
  return (
    <details className="slip">
      <summary>
        <Icon name="list" size={18} /> Accountability record
        <Chip tone={b.balanced ? 'go' : 'block'}>{b.balanced ? 'Balances' : 'Does not balance'}</Chip>
      </summary>
      <div className="slip__body">
        <p className="slip__route">
          {run.sourcePointName} → {destination} · {run.volunteerName} · {itemWord(run.itemType)}
        </p>
        <dl className="slip__rows">
          {rows.map(([label, qty], i) => (
            <div key={label} className={i === 0 ? 'slip__row slip__row--head' : 'slip__row'}>
              <dt>{label}</dt>
              <dd className="num">{qty}</dd>
            </div>
          ))}
        </dl>
        <p className="slip__equation num">{b.text}</p>
      </div>
    </details>
  );
}
