import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { NeedForm } from '../components/Actions.jsx';
import { Button, Empty, Notice } from '../components/ui.jsx';
import { itemWord } from '../lib/runs.js';
import { PageHead, RunRow, cap, href, useWorld } from './common.jsx';
import RunDetail from './RunDetail.jsx';

// How much of a request is covered: delivered, on the way, and still open.
function NeedBar({ need }) {
  const open = Math.max(need.openNeed, 0);
  const parts = [['go', need.delivered, 'Delivered'], ['steel', need.incoming, 'On the way'], ['outline', open, 'Still needed']].filter(([, n]) => n > 0);
  return (
    <>
      <div className="minibar minibar--tall" role="img" aria-label={`${need.delivered} delivered, ${need.incoming} on the way, ${open} still needed`}>
        {parts.map(([kind, n]) => <span key={kind} className={`qtybar__seg qtybar__seg--${kind}`} style={{ flexGrow: n }}><span className="num">{n}</span></span>)}
      </div>
      <ul className="qtybar__legend qtybar__legend--inline">
        <li><span className="swatch swatch--go" aria-hidden="true" />Delivered <strong className="num">{need.delivered}</strong></li>
        <li><span className="swatch swatch--steel" aria-hidden="true" />On the way <strong className="num">{need.incoming}</strong></li>
        <li><span className="swatch swatch--outline" aria-hidden="true" />Still needed <strong className="num">{open}</strong></li>
      </ul>
    </>
  );
}

function Requests() {
  const { needs, link, active } = useWorld();
  const [editing, setEditing] = useState(null);
  const myTurn = active.filter((i) => i.desc.owner === 'shelter');
  return (
    <>
      <PageHead eyebrow="Shelter" title="What we need" />
      {myTurn.length > 0 && (
        <Notice tone="info" title={`${myTurn.length === 1 ? 'A delivery is' : `${myTurn.length} deliveries are`} waiting for your count.`}
          action={<a className="btn btn--primary" href={href(link, `incoming/${myTurn[0].run.id}`)}>Count what arrived</a>} />
      )}
      <ul className="needs">
        {needs.map((n) => (
          <li key={n.id} className="need">
            <div className="need__head">
              <div>
                <h2>{cap(itemWord(n.itemType))}</h2>
                <p className="muted">Requested <strong className="num">{n.requested}</strong></p>
              </div>
              {editing !== n.id && <Button variant="outline" icon="edit" onClick={() => setEditing(n.id)}>Change request</Button>}
            </div>
            <NeedBar need={n} />
            {n.openNeed < 0 && <p className="note"><Icon name="alert" size={16} /> You lowered this below what is already on the way. The coordinator will redirect the extra {-n.openNeed}.</p>}
            {editing === n.id && <NeedForm need={n} onClose={() => setEditing(null)} />}
          </li>
        ))}
      </ul>
    </>
  );
}

function Incoming() {
  const { link, active, finished } = useWorld();
  return (
    <>
      <PageHead eyebrow="Shelter" title="Incoming deliveries" />
      {active.length + finished.length === 0 ? (
        <Empty icon="van" title="Nothing is on its way.">When a volunteer claims one of your requests, it shows here with a live count.</Empty>
      ) : (
        <>
          <ul className="rows">{active.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `incoming/${i.run.id}`)} showMyTurn={i.desc.owner === 'shelter'} />)}</ul>
          {finished.length > 0 && <section className="block"><h2>Closed</h2><ul className="rows">{finished.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `incoming/${i.run.id}`)} />)}</ul></section>}
        </>
      )}
    </>
  );
}

export default function Shelter({ sub, link }) {
  const detail = sub.match(/^incoming\/([\w-]+)$/);
  if (detail) return <RunDetail runId={detail[1]} backHref={href(link, 'incoming')} backLabel="Incoming deliveries" />;
  if (sub === 'incoming') return <Incoming />;
  return <Requests />;
}
