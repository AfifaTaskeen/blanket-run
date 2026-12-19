import { useEffect, useMemo, useState } from 'react';
import { Button, Notice } from './ui.jsx';
import * as cmd from '../lib/commands.js';
import { handoversOf } from '../lib/runs.js';
import { DEMO_LAYOUT, LAYOUT_NOTE, positionOf, straightLineKm } from '../lib/layout.js';
import { RANKING, placementFor, recommend } from '../lib/redistribute.js';

// ---- The route schematic ----
// The drawing carries only shapes and stop numbers; names, quantities and the distance are in the numbered key under it,
// so no label can ever collide with a line. Solid green = confirmed (a delivery both sides counted).
// Dashed blue = proposed (nothing is approved yet). Shape, number and words carry the meaning, never colour alone.
// Positions come from the invented demo layout (lib/layout.js).
const W = 360;
const H = 190;
const PAD_X = 44;
const PAD_Y = 34;

function project(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((W - 2 * PAD_X) / spanX, (H - 2 * PAD_Y) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (H - spanY * scale) / 2;
  // North is up, so a larger y (further north) is drawn higher.
  return (p) => ({ x: offX + (p.x - minX) * scale, y: H - (offY + (p.y - minY) * scale) });
}

export function RouteSchematic({ run, needs, handovers, proposed, layout = DEMO_LAYOUT }) {
  const centre = { id: run.sourcePointId, name: run.sourcePointName, at: positionOf('point', run.sourcePointId, layout) };
  const stops = [];
  for (const h of handoversOf(handovers, run.id).filter((x) => x.status === 'CONFIRMED' && x.type === 'DELIVERY')) {
    const need = needs.find((n) => n.id === h.needId);
    if (!need) continue;
    const existing = stops.find((s) => s.id === need.shelterId);
    if (existing) existing.qty += h.confirmedQty ?? 0;
    else stops.push({ id: need.shelterId, name: need.shelterName, qty: h.confirmedQty ?? 0, at: positionOf('shelter', need.shelterId, layout) });
  }
  const target = { id: proposed.shelterId, name: proposed.shelterName, at: positionOf('shelter', proposed.shelterId, layout) };
  const chain = [centre, ...stops];
  if (!target.at || chain.some((n) => !n.at)) return <p className="muted rmap__none">No map: a position is missing from the demo layout.</p>;

  const to = project([...chain, target].map((n) => n.at));
  const place = (n) => ({ ...n, ...to(n.at) });
  const done = chain.map(place);
  const plan = place(target);
  const from = done.at(-1); // the proposed leg starts at the last confirmed stop
  const km = straightLineKm(chain.at(-1).at, target.at);

  const key = [
    { n: 1, kind: 'centre', name: centre.name, status: 'Confirmed', detail: 'Collection centre, pickup confirmed' },
    ...stops.map((s, i) => ({ n: i + 2, kind: 'done', name: s.name, status: 'Confirmed', detail: `${s.qty} delivered` })),
    { n: chain.length + 1, kind: 'plan', name: target.name, status: 'Proposed', detail: `About ${km} km from ${chain.at(-1).name}, in a straight line` },
  ];
  const caption = `Route in ${key.length} stops. ${key.map((k) => `${k.n}: ${k.name}, ${k.status.toLowerCase()}, ${k.detail}`).join('. ')}.`;

  return (
    <figure className="rmap">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption} className="rmap__svg">
        {done.slice(1).map((n, i) => (
          <line key={n.id} className="rmap__leg rmap__leg--done" x1={done[i].x} y1={done[i].y} x2={n.x} y2={n.y} />
        ))}
        <line className="rmap__leg rmap__leg--plan" x1={from.x} y1={from.y} x2={plan.x} y2={plan.y} />
        <rect className="rmap__node rmap__node--centre" x={done[0].x - 12} y={done[0].y - 12} width="24" height="24" rx="3" />
        {done.slice(1).map((n) => <circle key={n.id} className="rmap__node rmap__node--done" cx={n.x} cy={n.y} r="12" />)}
        <circle className="rmap__node rmap__node--plan" cx={plan.x} cy={plan.y} r="12" />
        {[...done, plan].map((n, i) => (
          <text key={`${n.id}-${i}`} className={`rmap__num ${n === plan ? 'rmap__num--plan' : ''}`} x={n.x} y={n.y} textAnchor="middle" dominantBaseline="central">{i + 1}</text>
        ))}
      </svg>
      <ol className="rmap__key" aria-label="Stops">
        {key.map((k) => (
          <li key={k.n} className={`rmap__stop rmap__stop--${k.kind}`}>
            <span className={`rmap__badge rmap__badge--${k.kind}`} aria-hidden="true">{k.n}</span>
            <span><strong>{k.name}</strong> <span className="rmap__status">{k.status}</span><br /><span className="muted">{k.detail}</span></span>
          </li>
        ))}
      </ol>
      <figcaption className="rmap__legend">
        <span><i className="rmap__keyline rmap__keyline--done" /> Confirmed</span>
        <span><i className="rmap__keyline rmap__keyline--plan" /> Proposed, not approved</span>
        <span className="muted">{LAYOUT_NOTE}</span>
      </figcaption>
    </figure>
  );
}

// ---- The coordinator's recommendation panel ----
// readOnly: show the advice and the map but offer no button (the guided demo approves it in its next step, and says so).
export function RedistributionPanel({ run, needs, handovers, desc, redirect, note, readOnly = false }) {
  const placement = placementFor(run, desc);
  const result = useMemo(
    () => (placement ? recommend({ run, qty: placement.qty, needs, handovers }) : null),
    [run, placement?.qty, placement?.mode, needs, handovers], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [picked, setPicked] = useState(null);
  const top = result?.candidates[0]?.needId ?? null;
  // Keep the choice only while it is still a candidate. Demand can change under us; the list is recalculated each refresh.
  const chosen = result?.candidates.find((c) => c.needId === picked) ?? result?.candidates[0] ?? null;
  useEffect(() => { if (picked && !result?.candidates.some((c) => c.needId === picked)) setPicked(null); }, [result, picked]);
  if (!placement || !result) return null;

  const { qty, word } = result;
  const live = placement.mode === 'now';
  const canApprove = live && !readOnly;
  const shelter = desc.shelter;

  return (
    <section className="panel panel--exception reco" aria-labelledby="reco-h">
      <h3 id="reco-h">Where should the {qty} {word} go?</h3>
      <p className="muted">
        {live
          ? `${run.volunteerName} carries ${qty} ${word} that ${shelter} no longer needs. These suggestions are advice only: nothing is reserved until you approve one.`
          : `Preview. ${shelter} still wants ${desc.deliver}. Once that delivery is confirmed, ${run.volunteerName} will hold the other ${qty}, and this is where they could go. A redirect moves everything a run carries, so it can be approved only after that.`}
      </p>

      {result.candidates.length > 0 ? (
        <>
          <fieldset className="choice">
            <legend className="sr-only">Suggested destinations, best first</legend>
            {result.candidates.map((c) => (
              <label key={c.needId} className={`choice__item ${chosen?.needId === c.needId ? 'is-on' : ''}`}>
                <input type="radio" name="reco" checked={chosen?.needId === c.needId} onChange={() => setPicked(c.needId)} />
                <span>
                  <strong>{c.rank}. {c.shelterName}</strong>
                  {c.needId === top && result.candidates.length > 1 ? ' · suggested' : ''}
                </span>
                <span className="num muted">needs {c.openNeed}{c.distanceKm != null ? ` · ${c.distanceKm} km` : ''}</span>
              </label>
            ))}
          </fieldset>

          {chosen && (
            <>
              <ul className="reco__why" aria-label={`Why ${chosen.shelterName}`}>
                {chosen.reasons.map((text) => <li key={text}>{text}</li>)}
              </ul>
              <RouteSchematic run={run} needs={needs} handovers={handovers} proposed={chosen} />
              {canApprove ? (
                <Button variant="primary" busy={redirect.busy} onClick={() => redirect.send(cmd.redirect(run, chosen.needId))}>
                  Approve redirect to {chosen.shelterName}
                </Button>
              ) : live ? (
                <p className="muted"><strong>Advice only.</strong> Nothing has been approved. In the guided demo, the next step approves the top suggestion as the coordinator.</p>
              ) : (
                <p className="muted"><strong>Not yet approvable.</strong> Confirm the delivery to {shelter} first.</p>
              )}
              {canApprove && <p className="muted reco__fine">The server checks again when you approve. If {chosen.shelterName}'s request or this delivery changed in the meantime, it refuses and this list updates.</p>}
            </>
          )}
        </>
      ) : (
        <Notice tone="info" title={`No shelter can take all ${qty} ${word}.`}>
          <p>The items must stay together, so a shelter needs room for all {qty}. Ordering a return brings them back to {result.fallback.pointName}.</p>
          {canApprove && (
            <Button variant="primary" busy={redirect.busy} onClick={() => redirect.send(cmd.redirect(run, result.fallback.destination))}>
              Order a return to {result.fallback.pointName}
            </Button>
          )}
        </Notice>
      )}

      {note}

      <details className="reco__how">
        <summary>How this is ranked</summary>
        <ol>{RANKING.map((c) => <li key={c.key}>{c.label}</li>)}</ol>
        <p>{result.urgencyNote}</p>
        {result.excluded.length > 0 && (
          <>
            <p><strong>Not eligible</strong></p>
            <ul>{result.excluded.map((e) => <li key={e.needId}>{e.shelterName} ({e.needId}): {e.reason}</li>)}</ul>
          </>
        )}
        <p className="muted">{LAYOUT_NOTE}</p>
      </details>
    </section>
  );
}
