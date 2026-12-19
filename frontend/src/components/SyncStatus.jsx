import Icon from './Icon.jsx';
import { Button, Chip } from './ui.jsx';
import { useOutbox, useWorkspaceEntries } from '../lib/OutboxProvider.jsx';

const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
const times = (n) => `${n} time${n === 1 ? '' : 's'}`;

// What a person should read for one waiting change. Plain words; the state is also in the chip, never colour alone.
function explain(entry, { online, blocked }) {
  switch (entry.state) {
    case 'sending':
      return { tone: 'wait', chip: 'Sending…', text: 'Sending now.' };
    case 'synced':
      return {
        tone: 'go',
        chip: 'Synced',
        text: entry.stale
          ? 'Recorded. You counted this on an earlier version of the plan, so the server marked it that way.'
          : entry.replayed
            ? 'Recorded. The server already had this one, so it was not counted twice.'
            : 'Recorded by the server.',
      };
    case 'failed':
      return { tone: 'block', chip: 'Failed', text: entry.failure?.message ?? 'The server refused this.' };
    case 'stalled':
      return { tone: 'block', chip: 'Failed', text: 'We could not reach the server after several tries. It is still saved here, and it may or may not have been recorded. "Send now" checks without risk of doing it twice.' };
    default:
      return {
        tone: 'wait',
        chip: 'Pending sync',
        text: !online
          ? 'Saved on this device. It sends by itself when you are back online.'
          : blocked
            ? 'Waiting for your earlier count of this handover to send first.'
            : entry.maybeApplied
              ? 'Not confirmed yet. Trying again by itself, as the same request.'
              : 'Saved on this device. Sending shortly.',
      };
  }
}

export function SyncRow({ entry }) {
  const { online, retry, dismiss, isBlocked } = useOutbox();
  const info = explain(entry, { online, blocked: isBlocked(entry) });
  const canSend = (entry.state === 'queued' && online && !isBlocked(entry)) || entry.state === 'stalled';
  return (
    <li className={`syncrow syncrow--${info.tone}`} data-state={entry.state}>
      <div className="syncrow__top">
        <p className="syncrow__label">{entry.label}</p>
        <Chip tone={info.tone}>{info.chip}</Chip>
      </div>
      <p className="syncrow__meta">
        {entry.kind === 'report' ? 'Counted' : 'Made'} at {clock(entry.createdAt)}
        {entry.attempts > 0 && entry.state !== 'synced' ? ` · tried ${times(entry.attempts)}` : ''}
      </p>
      <p className="syncrow__text">{info.text}</p>
      <div className="syncrow__actions">
        {canSend && <Button variant="outline" onClick={() => retry(entry.id)}>Send now</Button>}
        {entry.state === 'stalled' && <Button variant="ghost" onClick={() => dismiss(entry.id)}>Discard</Button>}
        {entry.state === 'failed' && <Button variant="outline" onClick={() => dismiss(entry.id)}>Dismiss</Button>}
        {entry.state === 'synced' && <Button variant="ghost" onClick={() => dismiss(entry.id)}>Clear</Button>}
      </div>
    </li>
  );
}

export function SyncRows({ entries }) {
  if (!entries.length) return null;
  return <ul className="syncrows" aria-label="Changes saved on this device">{entries.map((e) => <SyncRow key={e.id} entry={e} />)}</ul>;
}

// The strip at the top of every workspace. It appears only when there is something to say: offline, waiting, failed
// or recently synced. Online with nothing waiting, it is not there.
export default function SyncStatus({ link }) {
  const { online, retryAll, persistent } = useOutbox();
  const mine = useWorkspaceEntries(link);
  const waiting = mine.filter((e) => e.state === 'queued' || e.state === 'sending');
  const reports = waiting.filter((e) => e.kind === 'report').length;
  const changes = waiting.length - reports;
  const failed = mine.filter((e) => e.state === 'failed' || e.state === 'stalled').length;
  const synced = mine.filter((e) => e.state === 'synced').length;
  if (online && persistent && mine.length === 0) return null;

  const pendingWords = [reports && `${reports} report${reports === 1 ? '' : 's'}`, changes && `${changes} unconfirmed change${changes === 1 ? '' : 's'}`].filter(Boolean).join(', ');
  return (
    <section className={`sync ${online ? '' : 'sync--offline'}`} aria-label="Sync status">
      <div className="sync__head">
        <div className="sync__chips" role="status" aria-live="polite">
          {!online && (
            <span className="chip chip--offline">
              <Icon name="offline" size={14} /> Offline
            </span>
          )}
          {waiting.length > 0 && <Chip tone="wait">Pending sync · {pendingWords}</Chip>}
          {failed > 0 && <Chip tone="block">Failed · {failed}</Chip>}
          {synced > 0 && <Chip tone="go">Synced · {synced}</Chip>}
        </div>
        {online && waiting.length > 1 && ( // with one waiting change its own row has the button
          <Button variant="outline" onClick={retryAll}>Send all now</Button>
        )}
      </div>
      {!online && (
        <p className="sync__text">
          {reports > 0
            ? 'Your counts are saved on this device and send by themselves when you are back online. Nothing is recorded until the server confirms it.'
            : 'You can still count and report. Counts are saved on this device and sent when you are back online. Anything else needs a connection.'}
        </p>
      )}
      {waiting.length > 0 && (
        <p className="sync__text sync__text--note">
          Keep this tab open. Reloading is safe, but closing the tab loses anything not yet sent, and nothing sends while the tab is closed.
        </p>
      )}
      {!persistent && <p className="sync__text sync__text--warn">This browser would not keep reports on this device. If you reload or close this tab before they send, they will be lost.</p>}
      <SyncRows entries={mine} />
    </section>
  );
}
