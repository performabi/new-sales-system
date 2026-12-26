interface Props { value: string; onChange: (pin: string) => void }

const KEY = { fontSize: '1.3rem', padding: '14px', fontWeight: 700, minHeight: '56px' } as const;

/** On-screen number keypad for touchscreen tills. A keyboard works too. */
export default function PinPad({ value, onChange }: Props) {
  const add = (digit: string) => { if (value.length < 8) onChange(value + digit); };
  const back = () => onChange(value.slice(0, -1));
  const key = (label: string, onClick: () => void, name?: string) => (
    <button key={label} type="button" className="btn btn-ghost" style={KEY} aria-label={name} onClick={onClick}>{label}</button>
  );
  return (
    <div onKeyDown={(e) => { if (/^\d$/.test(e.key)) add(e.key); else if (e.key === 'Backspace') back(); }}>
      <div aria-live="polite" aria-label={`${value.length} digits entered`} style={{ fontSize: '2rem', letterSpacing: '8px', margin: '8px 0 16px', fontFamily: 'monospace', textAlign: 'center', color: 'var(--text-primary)' }}>
        {value ? '•'.repeat(value.length) : '—'}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', maxWidth: '260px', margin: '0 auto' }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => key(n, () => add(n)))}
        {key('CLR', () => onChange(''), 'Clear')}
        {key('0', () => add('0'))}
        {key('⌫', back, 'Delete last digit')}
      </div>
    </div>
  );
}
