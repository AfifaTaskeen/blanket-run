import Icon from '../components/Icon.jsx';
import { Chip } from '../components/ui.jsx';
import { MiniBar } from '../components/RunTracker.jsx';
import { useLedger } from '../lib/ledger.jsx';
import { describeRun, destinationName, isClosed, itemWord } from '../lib/runs.js';

export const wsPath = (link) => (link.subject ? `${link.role}/${link.subject}` : link.role);
export const href = (link, sub = '') => `#/w/${wsPath(link)}${sub ? `/${sub}` : ''}`;
export const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// Everything the screens derive from the ledger, computed once per render.
export function useWorld() {
  const { data, link } = useLedger();
  const { needs, handovers } = data;
  const runs = data.runs.map((run) => ({ run, desc: describeRun(run, { needs, handovers }), destination: destinationName(run, needs) }));
  const active = runs.filter((r) => !isClosed(r.run));
  const finished = runs.filter((r) => isClosed(r.run));
  return { data, link, role: data.you.role, needs, handovers, runs, active, finished };
}

const CHIP_TEXT = { unacknowledged: 'Plan changed', disputed: 'Counts differ', handover: 'Waiting for a count', pickup: 'Ready for pickup', delivery: 'On the way', return: 'Returning', surplus: 'Surplus to place', ready: 'Ready to close', closed: 'Closed' };
const CHIP_TONE = { unacknowledged: 'exception', disputed: 'block', handover: 'wait', pickup: 'info', delivery: 'info', return: 'info', surplus: 'exception', ready: 'go', closed: 'go' };

export function StageChip({ desc }) {
  const tone = desc.stage === 'delivery' && desc.surplus > 0 ? 'exception' : CHIP_TONE[desc.stage];
  const text = desc.stage === 'delivery' && desc.surplus > 0 ? `${desc.surplus} surplus` : CHIP_TEXT[desc.stage];
  return <Chip tone={tone}>{text}</Chip>;
}

// One delivery in a list: where, who, how it stands, and a link in.
export function RunRow({ item, to, showMyTurn, hint }) {
  const { run, desc, destination } = item;
  return (
    <li>
      <a className={`rowlink ${showMyTurn ? 'rowlink--mine' : ''}`} href={to}>
        <div className="rowlink__main">
          <p className="rowlink__title">
            {run.sourcePointName} <Icon name="arrow" size={14} /> {destination}
          </p>
          <p className="rowlink__meta">
            {run.volunteerName} · {run.claimed} {itemWord(run.itemType, run.claimed)}
          </p>
          <MiniBar run={run} />
          <p className="rowlink__next">{desc.headline}</p>
          {hint && <p className="rowlink__hint"><Icon name="swap" size={14} /> {hint}</p>}
        </div>
        <div className="rowlink__side">
          <StageChip desc={desc} />
          <Icon name="chevron" size={18} />
        </div>
      </a>
    </li>
  );
}

export function PageHead({ eyebrow, title, children }) {
  const { updatedAt, refresh, error } = useLedger();
  return (
    <div className="pagehead">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
      </div>
      <div className="pagehead__side">
        {children}
        <button type="button" className="syncbtn" onClick={refresh} aria-label="Refresh data">
          <Icon name="refresh" size={16} />
          <span>{error ? 'Offline: retrying' : updatedAt ? `Updated ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Loading'}</span>
        </button>
      </div>
    </div>
  );
}
