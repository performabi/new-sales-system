import { useEffect, useState } from 'react';
import { desktop, type TillStatus } from '../../devices/desktop';
import { useAppStore } from '../../store/appStore';
import Modal from '../UI/Modal';
import ConfirmDialog from '../UI/ConfirmDialog';

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never');

/** Installed till only: is it online, and has everything been sent? */
export default function TillStatusBar() {
  const [s, setS] = useState<TillStatus | null>(null);
  const [problems, setProblems] = useState<Array<{ id: string; at: string; total: number; error: string }> | null>(null);
  useEffect(() => {
    if (!desktop) return;
    void desktop.status().then(setS);
    return desktop.onStatus(setS);
  }, []);
  const busy = useAppStore((x) => x.basketTabs.some((t) => t.items.length > 0));
  const addToast = useAppStore((x) => x.addToast);
  const [updating, setUpdating] = useState(false);
  const [asking, setAsking] = useState(false);
  if (!desktop || !s) return null;

  const update = async () => {
    setAsking(false);
    setUpdating(true);
    const r = await desktop!.update!();
    if (!r.ok) { setUpdating(false); addToast('error', r.error || 'The update did not install'); }
  };

  const colour = s.revoked || s.problems ? 'var(--error)' : s.online ? '#67ffa6' : '#ffc857';
  const waiting = `${s.pending} ${s.pending === 1 ? 'record' : 'records'}`;
  const text = s.revoked ? 'This till has been disconnected by head office'
    : s.online ? (s.syncing ? `Sending ${waiting}…` : s.pending ? `${waiting} waiting to send` : 'Online. Everything is sent.')
      : `Offline. You can keep selling.${s.pending ? ` ${waiting} will be sent later.` : ''}`;
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 16px', fontSize: '0.8rem', background: 'rgba(0,0,0,0.35)', color: '#fff', flexShrink: 0 }}>
      <span aria-hidden style={{ width: 9, height: 9, borderRadius: '50%', background: colour }} />
      <span>{text}</span>
      {s.problems > 0 && (
        <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '0.75rem', color: 'var(--error)' }} onClick={async () => setProblems(await desktop!.problems())}>
          {s.problems} need attention
        </button>
      )}
      {s.update && desktop.update && (
        <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '0.75rem', color: '#ffc857' }} disabled={updating || busy} title={busy ? 'Finish the open basket first' : undefined} onClick={() => setAsking(true)}>
          {updating ? 'Downloading update…' : `Update to ${s.update}`}
        </button>
      )}
      <span style={{ marginLeft: 'auto', opacity: 0.7 }}>Last sent {time(s.last_sync)} · Prices from {time(s.data_from)}</span>
      <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '0.75rem' }} disabled={s.syncing || s.revoked} onClick={async () => setS(await desktop!.syncNow())}>Send now</button>
      {asking && <ConfirmDialog title={`Install version ${s.update} now?`} message="The till closes and opens again by itself in a minute or two. Saved sales are kept." confirmLabel="Install" onCancel={() => setAsking(false)} onConfirm={update} />}
      {problems && (
        <Modal isOpen onClose={() => setProblems(null)} title="Sales head office could not accept">
          <p style={{ marginBottom: '12px' }}>These sales are still saved on this till. Give this list to head office.</p>
          <table className="data-table"><thead><tr><th>Receipt</th><th>Time</th><th>Total</th><th>Reason</th></tr></thead>
            <tbody>{problems.map((p) => <tr key={p.id}><td>{p.id.slice(0, 8).toUpperCase()}</td><td>{time(p.at)}</td><td>{p.total.toFixed(2)}</td><td>{p.error}</td></tr>)}</tbody></table>
        </Modal>
      )}
    </div>
  );
}
