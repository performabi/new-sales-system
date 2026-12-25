import { useDevices } from '../../devices/useDevices';

export default function WeightMonitor() {
  const { scale } = useDevices();
  if (scale.link === 'off') return null;
  return (
    <div title={scale.message} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 12px', background: 'rgba(0,0,0,0.3)', borderRadius: '6px', flexShrink: 0, fontSize: '0.85rem' }}>
      <span style={{ opacity: 0.6 }}>Scale:</span>
      <span style={{ fontFamily: 'monospace', fontWeight: 700, color: scale.weight?.stable ? 'var(--accent)' : 'var(--text-primary)' }}>
        {scale.weight ? `${scale.weight.kg.toFixed(3)} kg` : scale.link === 'connecting' ? 'connecting…' : 'check'}
      </span>
    </div>
  );
}
