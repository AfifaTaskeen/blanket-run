import Icon from '../components/Icon.jsx';
import { IntakeForm } from '../components/Actions.jsx';
import { Empty } from '../components/ui.jsx';
import { supplyRows } from '../lib/insight.js';
import { itemWord, needsAttention } from '../lib/runs.js';
import { placementFor, recommend, suggestionLine } from '../lib/redistribute.js';
import { PageHead, RunRow, cap, href, useWorld } from './common.jsx';
import RunDetail from './RunDetail.jsx';

function SupplyDemand({ data, active }) {
  const rows = supplyRows(data, active);
  return (
    <section className="block" aria-labelledby="sd-h">
      <h2 id="sd-h">Supply and demand</h2>
      <div className="tablewrap">
        <table className="data">
          <thead>
            <tr><th scope="col">Item</th><th scope="col" className="num">In stock</th><th scope="col" className="num">Needed, not yet claimed</th><th scope="col" className="num">On the road</th><th scope="col" className="num">With volunteers</th><th scope="col" className="num">Surplus to place</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.type}>
                <th scope="row">{cap(itemWord(r.type))}</th>
                <td className="num bignum">{r.inStock}</td>
                <td className="num bignum">{r.needed}</td>
                <td className="num bignum">{r.onTheRoad}</td>
                <td className="num bignum">{r.withVolunteers}</td>
                <td className={`num bignum${r.surplusToPlace > 0 ? ' bignum--flag' : ''}`}>{r.surplusToPlace}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Overview() {
  const { data, link, active, needs, handovers } = useWorld();
  // A short suggestion on rows where leftover items need a home (the full explanation is on the delivery screen).
  const hintFor = ({ run, desc }) => {
    const placement = placementFor(run, desc);
    return placement?.mode === 'now' ? suggestionLine(recommend({ run, qty: placement.qty, needs, handovers })) : null;
  };
  const attention = active.filter((i) => needsAttention(i.desc, 'coordinator'));
  const rest = active.filter((i) => !needsAttention(i.desc, 'coordinator'));
  return (
    <>
      <PageHead eyebrow="Coordinator" title="Today">
        <a className="btn btn--primary" href={href(link, 'stock')}>Record a donation</a>
      </PageHead>
      <section className="block" aria-labelledby="att-h">
        <h2 id="att-h">
          <Icon name="alert" size={22} /> Needs your attention
        </h2>
        {attention.length === 0 ? (
          <Empty icon="check" title="Nothing needs you right now.">A delivery appears here when it needs a count from you, a decision, or is ready to close.</Empty>
        ) : (
          <ul className="rows">{attention.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `deliveries/${i.run.id}`)} showMyTurn hint={hintFor(i)} />)}</ul>
        )}
      </section>
      {rest.length > 0 && (
        <section className="block" aria-labelledby="act-h">
          <h2 id="act-h">On the road</h2>
          <ul className="rows">{rest.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `deliveries/${i.run.id}`)} />)}</ul>
        </section>
      )}
      <SupplyDemand data={data} active={active} />
    </>
  );
}

function Deliveries() {
  const { link, active, finished } = useWorld();
  return (
    <>
      <PageHead eyebrow="Coordinator" title="Deliveries" />
      {active.length + finished.length === 0 ? (
        <Empty icon="van" title="No deliveries yet.">When a volunteer claims a request, it appears here with its full accounting. Open the volunteer view from the demo bar to claim one.</Empty>
      ) : (
        <>
          <ul className="rows">{active.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `deliveries/${i.run.id}`)} />)}</ul>
          {finished.length > 0 && (
            <section className="block"><h2>Closed</h2><ul className="rows">{finished.map((i) => <RunRow key={i.run.id} item={i} to={href(link, `deliveries/${i.run.id}`)} />)}</ul></section>
          )}
        </>
      )}
    </>
  );
}

function Stock() {
  const { data } = useWorld();
  return (
    <>
      <PageHead eyebrow="Coordinator" title="Stock" />
      <IntakeForm points={data.points} />
      <section className="block" aria-labelledby="st-h">
        <h2 id="st-h">At each collection centre</h2>
        <div className="tablewrap">
          <table className="data">
            <thead>
              <tr><th scope="col">Centre</th><th scope="col">Item</th><th scope="col" className="num">Available</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">With volunteers</th><th scope="col" className="num">Delivered</th></tr>
            </thead>
            <tbody>
              {data.stock.map((s) => (
                <tr key={`${s.pointId}${s.itemType}`}>
                  <th scope="row">{s.pointName}</th><td>{cap(itemWord(s.itemType))}</td>
                  <td className="num bignum">{s.available}</td><td className="num">{s.reserved}</td><td className="num">{s.carried}</td><td className="num">{s.delivered}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export default function Coordinator({ sub, link }) {
  const detail = sub.match(/^deliveries\/([\w-]+)$/);
  if (detail) return <RunDetail runId={detail[1]} backHref={href(link, 'deliveries')} backLabel="All deliveries" />;
  if (sub === 'deliveries') return <Deliveries />;
  if (sub === 'stock') return <Stock />;
  return <Overview />;
}
