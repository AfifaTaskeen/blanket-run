import Icon from '../components/Icon.jsx';
import { AckBar, CountForm, CoordinatorRunActions } from '../components/Actions.jsx';
import { DisputeCard, NextStep, QtyBar, SlipRecord, Timeline } from '../components/RunTracker.jsx';
import ReportButton from '../components/ReportButton.jsx';
import { Empty } from '../components/ui.jsx';
import { describeRun, disputeSummary, handoverPlan, itemWord, sideOf, volunteerWords } from '../lib/runs.js';
import { StageChip, useWorld } from './common.jsx';

// One delivery, in full. The same screen for every role; what differs is the action panel at the bottom.
export default function RunDetail({ runId, backHref, backLabel }) {
  const { runs, needs, handovers, role } = useWorld();
  const item = runs.find((r) => r.run.id === runId);
  if (!item) {
    return (
      <>
        <a className="back" href={backHref}><Icon name="back" size={16} /> {backLabel}</a>
        <Empty icon="search" title="This delivery is not in your view.">It may belong to someone else, or the link is old.</Empty>
      </>
    );
  }
  const { run, desc, destination } = item;
  const plan = handoverPlan(run, handovers);
  const canCount = plan && sideOf(role, plan.type);
  const newPlan = describeRun({ ...run, ackedVersion: run.instructionVersion }, { needs, handovers });
  const words = volunteerWords(newPlan, run); // set only when the volunteer carries more than the shelter now wants

  return (
    <>
      <a className="back" href={backHref}>
        <Icon name="back" size={16} /> {backLabel}
      </a>
      <header className="detailhead">
        <div>
          <p className="eyebrow">
            {run.volunteerName} · {run.claimed} {itemWord(run.itemType, run.claimed)}
          </p>
          <h1>
            {run.sourcePointName} <Icon name="arrow" size={26} /> {destination}
          </h1>
        </div>
        <StageChip desc={desc} />
      </header>

      <div className="detailgrid">
        <div className="detailgrid__next">
          <NextStep run={run} desc={desc} viewerRole={role} />
          <DisputeCard summary={disputeSummary(plan?.handover, run, needs, role)} />
        </div>
        <div className="detailgrid__actions" aria-label="Actions">
          {role === 'volunteer' && <AckBar run={run} headline={words?.headline ?? newPlan.headline} extra={words?.detail} />}
          {/* The key changes when a dispute begins, so "Count recorded." from the first report cannot linger beside "Recount".
              It deliberately does NOT change when the first report lands, so that confirmation stays. */}
          {canCount && run.ackedVersion >= run.instructionVersion && <CountForm key={`${run.id}#${plan.no}#${plan.handover?.status === 'DISPUTED' ? 'dispute' : 'open'}`} run={run} plan={plan} role={role} />}
          {role === 'coordinator' && <CoordinatorRunActions run={run} needs={needs} handovers={handovers} desc={desc} />}
        </div>
        <section className="block detailgrid__bar" aria-label="Where every item is">
          <h2>Where every item is</h2>
          <QtyBar run={run} />
        </section>
        <section className="block detailgrid__history" aria-label="History">
          <h2>What has happened</h2>
          <Timeline run={run} handovers={handovers} needs={needs} />
        </section>
        <div className="detailgrid__record">
          <SlipRecord run={run} destination={destination} />
          {role === 'coordinator' && <ReportButton run={run} handovers={handovers} needs={needs} />}
        </div>
      </div>
    </>
  );
}
