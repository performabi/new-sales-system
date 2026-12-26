import type { ReceiptLine } from '../../devices/interfaces';

/** The receipt as it will print. */
export default function ReceiptPaper({ lines, columns = 48 }: { lines: ReceiptLine[]; columns?: number }) {
  const narrow = columns <= 34; // 58 mm paper
  return (
    <div style={{ width: narrow ? '52mm' : '72mm', margin: '0 auto', padding: '5mm 3mm', background: '#fff', color: '#000', borderRadius: '4px', fontFamily: "'Courier New', Courier, monospace", fontSize: narrow ? '10px' : '11px', lineHeight: 1.45 }}>
      {lines.map((l, i) => {
        if (l.type === 'barcode') return null; // barcodes are only on pack labels
        if (l.type === 'rule') return <div key={i} style={{ borderTop: '1px dashed #777', margin: '6px 0' }} />;
        if (l.type === 'image') return l.image ? <img key={i} src={l.image.data} alt="" style={{ display: 'block', margin: '4px auto', width: `${Math.min(100, (l.image.w / (narrow ? 384 : 576)) * 100)}%` }} /> : null;
        const big = l.type === 'title';
        const centred = big || l.type === 'center';
        return (
          <div key={i} style={{ display: 'flex', justifyContent: centred ? 'center' : 'space-between', gap: '8px', textAlign: centred ? 'center' : 'left', fontWeight: big || l.type === 'bold' ? 700 : 400, fontSize: big ? '15px' : l.type === 'bold' ? '13px' : undefined, whiteSpace: 'pre-wrap' }}>
            <span>{l.text}</span>{l.value !== undefined && <span style={{ whiteSpace: 'nowrap' }}>{l.value}</span>}
          </div>
        );
      })}
    </div>
  );
}
