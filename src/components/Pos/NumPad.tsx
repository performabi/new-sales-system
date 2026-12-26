import { cleanNumber } from '../../lib/math';

interface Props { value: string; onChange: (v: string) => void; decimals?: number; extra?: string[]; label?: string }

const KEY = { fontSize: '1.2rem', padding: '2px', fontWeight: 700, minHeight: 'clamp(38px, 6vh, 52px)', justifyContent: 'center' } as const;

/** On-screen keypad for the number boxes on a touchscreen till. */
export default function NumPad({ value, onChange, decimals = 0, extra, label = 'Keypad' }: Props) {
  const add = (k: string) => onChange(extra ? (value + k).slice(0, 40) : cleanNumber(value === '0' && k !== '.' ? k : value + k, decimals));
  const key = (text: string, onClick: () => void, name?: string) => (
    <button key={text} type="button" className="btn btn-ghost" style={KEY} aria-label={name} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>{text}</button>
  );
  const digit = (n: string) => key(n, () => add(n));
  const erase = key('⌫', () => onChange(value.slice(0, -1)), 'Delete last character');
  const clear = key('CLR', () => onChange(''), 'Clear');
  // With a decimal point the extra keys go down the side, so it still fits in four rows
  const keys = decimals > 0
    ? [digit('1'), digit('2'), digit('3'), erase, digit('4'), digit('5'), digit('6'), clear, digit('7'), digit('8'), digit('9'), key('.', () => add('.'), 'Decimal point'), <span key="gap" />, digit('0')]
    : [...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit), clear, digit('0'), erase];
  return (
    <div role="group" aria-label={label} style={{ display: 'grid', gridTemplateColumns: `repeat(${decimals > 0 ? 4 : 3}, 1fr)`, gap: '6px', width: '100%', maxWidth: '300px', margin: '8px auto' }}>
      {keys}
      {extra?.map((k) => key(k, () => add(k)))}
    </div>
  );
}
