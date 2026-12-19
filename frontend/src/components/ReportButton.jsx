import { useState } from 'react';
import { buildReport, reportFileName, toCsv } from '../lib/report.js';
import { Button } from './ui.jsx';

// Coordinator only. Builds the report from the delivery already on screen (nothing new is requested from the server and
// no token is read) and saves it as a spreadsheet file in the browser.
export default function ReportButton({ run, handovers, needs }) {
  const [saved, setSaved] = useState('');
  const [failed, setFailed] = useState(false);

  const download = () => {
    try {
      const report = buildReport({ run, handovers, needs, generatedAt: new Date().toISOString() });
      if (!report) throw new Error('nothing to report');
      const name = reportFileName(report);
      const url = URL.createObjectURL(new Blob([toCsv(report)], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFailed(false);
      setSaved(name);
    } catch {
      setSaved('');
      setFailed(true);
    }
  };

  return (
    <section className="block reportbox" aria-labelledby="report-h">
      <h2 id="report-h">Accountability report</h2>
      <p className="muted">
        A spreadsheet of this delivery: quantities, every handover, disputes and recounts, and whether it balances. It is
        copied from the data on this screen, so a count that is still alone stays hidden.
      </p>
      <Button variant="outline" icon="download" onClick={download}>
        Download report (CSV)
      </Button>
      <p className="muted reportbox__status" role="status">
        {saved && `Saved ${saved}.`}
        {failed && 'The report could not be saved. Refresh the page and try again.'}
      </p>
    </section>
  );
}
