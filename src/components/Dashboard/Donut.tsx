import { formatCurrency } from '../../lib/formatCurrency';

const COLOURS = ['#0f766e', '#d97706', '#2563eb', '#be123c', '#7c3aed', '#65a30d', '#0891b2', '#c026d3'];
const R = 60;
const AROUND = 2 * Math.PI * R;

/** A doughnut of one figure shared between the stores. Losses cannot be a slice, so they are only listed. */
export default function Donut({ title, slices }: { title: string; slices: Array<{ name: string; value: number }> }) {
  const whole = slices.reduce((t, s) => t + Math.max(0, s.value), 0);
  const total = slices.reduce((t, s) => t + s.value, 0);
  const starts = slices.map((_, i) => slices.slice(0, i).reduce((t, s) => t + Math.max(0, s.value), 0));
  return (
    <div className="card" style={{ padding: '20px' }}>
      <h3 style={{ marginBottom: '12px' }}>{title}</h3>
      <svg viewBox="0 0 160 160" role="img" aria-label={`${title}: ${slices.map((s) => `${s.name} ${formatCurrency(s.value)}`).join(', ')}`} style={{ display: 'block', width: '100%', maxWidth: '180px', margin: '0 auto' }}>
        <circle cx="80" cy="80" r={R} fill="none" stroke="var(--border-light)" strokeWidth="24" />
        {whole > 0 && slices.map((s, i) => s.value > 0 && (
          <circle key={s.name} cx="80" cy="80" r={R} fill="none" stroke={COLOURS[i % COLOURS.length]} strokeWidth="24" transform="rotate(-90 80 80)"
            strokeDasharray={`${(s.value / whole) * AROUND} ${AROUND}`} strokeDashoffset={-(starts[i] / whole) * AROUND}>
            <title>{`${s.name}: ${formatCurrency(s.value)}`}</title>
          </circle>
        ))}
        <text x="80" y="85" textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--text-primary)">{formatCurrency(total)}</text>
      </svg>
      <ul style={{ listStyle: 'none', padding: 0, margin: '14px 0 0' }}>
        {slices.map((s, i) => (
          <li key={s.name} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', fontSize: '0.85rem' }}>
            <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: COLOURS[i % COLOURS.length], flex: 'none' }} />
            <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{s.name}</span>
            <span style={{ fontFamily: 'monospace' }}>{formatCurrency(s.value)}</span>
            <span style={{ width: '42px', textAlign: 'right', color: 'var(--text-muted)' }}>{whole > 0 && s.value > 0 ? `${Math.round((s.value / whole) * 100)}%` : '—'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
