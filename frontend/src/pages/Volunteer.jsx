import { useState } from 'react';
import { ClaimForm, ClaimRefusal } from '../components/Actions.jsx';
import Icon from '../components/Icon.jsx';
import { Button, Empty, Notice } from '../components/ui.jsx';
import { itemWord } from '../lib/runs.js';
import { PageHead, RunRow, cap, href, useWorld } from './common.jsx';
import RunDetail from './RunDetail.jsx';

function Find() {
  const { data, link, active } = useWorld();
  const [open, setOpen] = useState(null);
  const [refusal, setRefusal] = useState(null); // why the last claim was refused; outlives the request card
  const mine = active.filter((i) => i.desc.owner === 'volunteer' || i.desc.owner === 'both');
  const wanted = data.needs.filter((n) => n.openNeed > 0 && data.stock.some((s) => s.itemType === n.itemType && s.available > 0));
  const unmet = data.needs.filter((n) => n.openNeed > 0 && !wanted.includes(n));

  return (
    <>
      <PageHead eyebrow={`Hi ${data.you.name}`} title="Find a delivery" />
      {refusal && <ClaimRefusal refusal={refusal} needs={data.needs} onDismiss={() => setRefusal(null)} />}
      {mine.length > 0 && (
        <Notice tone="info" title={mine.length === 1 ? 'You have a delivery to handle.' : `You have ${mine.length} deliveries to handle.`}
          action={<a className="btn btn--primary" href={href(link, `runs/${mine[0].run.id}`)}>Open it</a>} />
      )}
      {wanted.length === 0 ? (
        <Empty icon="check" title="Every request is covered.">Nothing needs a volunteer right now.</Empty>
      ) : (
        <ul className="rows rows--plain">
          {wanted.map((n) => {
            const total = data.stock.filter((s) => s.itemType === n.itemType).reduce((a, s) => a + s.available, 0);
            return (
              <li key={n.id} className="ask">
                <div className="ask__head">
                  <div>
                    <p className="ask__where"><Icon name="home" size={16} /> {n.shelterName}</p>
                    <h2>
                      Needs <span className="num">{n.openNeed}</span> {itemWord(n.itemType, n.openNeed)}
                    </h2>
                    <p className="muted">{total} {itemWord(n.itemType, total)} in stock across {data.stock.filter((s) => s.itemType === n.itemType && s.available > 0).length} centre(s)</p>
                  </div>
                  {open !== n.id && <Button variant="primary" onClick={() => setOpen(n.id)}>Claim</Button>}
                </div>
                {open === n.id && (
                  <ClaimForm need={n} stock={data.stock} onClose={() => setOpen(null)} onClaimed={(id) => { window.location.hash = href(link, `runs/${id}`).slice(1); }} onRefused={(error, before) => { setOpen(null); setRefusal({ error, before }); }} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {unmet.length > 0 && <p className="muted">{cap(unmet.map((n) => `${n.shelterName} (${itemWord(n.itemType)})`).join(', '))} need more, but there is no stock to collect.</p>}
    </>
  );
}

function MyRuns() {
  const { link, active, finished } = useWorld();
  return (
    <>
      <PageHead eyebrow="Volunteer" title="My deliveries" />
      {active.length + finished.length === 0 ? (
        <Empty icon="van" title="You have not claimed anything yet.">
          <a href={href(link)}>Find a delivery</a>
        </Empty>
      ) : (
        <>
          <ul className="rows">{active.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `runs/${i.run.id}`)} showMyTurn={i.desc.owner === 'volunteer' || i.desc.owner === 'both'} />)}</ul>
          {finished.length > 0 && <section className="block"><h2>Finished</h2><ul className="rows">{finished.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `runs/${i.run.id}`)} />)}</ul></section>}
        </>
      )}
    </>
  );
}

export default function Volunteer({ sub, link }) {
  const detail = sub.match(/^runs\/([\w-]+)$/);
  if (detail) return <RunDetail runId={detail[1]} backHref={href(link, 'runs')} backLabel="My deliveries" />;
  if (sub === 'runs') return <MyRuns />;
  return <Find />;
}
