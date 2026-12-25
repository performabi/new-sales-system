import Modal from '../UI/Modal';
import { buildReceiptLines, type ReceiptStore } from '../../devices/escpos';

interface ReceiptModalProps {
  onClose: () => void;
  onPrint: () => void;
  transaction: any;
  currencySymbol: string;
  store: ReceiptStore;
  title?: string;
}

/** Shows exactly the lines the receipt printer gets. */
export default function ReceiptModal({ onClose, onPrint, transaction, currencySymbol, store, title = 'Sale Complete' }: ReceiptModalProps) {
  const change = Number(transaction.change_due ?? 0);
  return (
    <Modal isOpen onClose={onClose} title={title}>
      <div style={{ minWidth: '300px' }}>
        {change > 0 && title === 'Sale Complete' && (
          <div style={{ textAlign: 'center', marginBottom: '16px', fontSize: '1.6rem', fontWeight: 700, color: 'var(--accent)' }}>
            Change {currencySymbol}{change.toFixed(2)}
          </div>
        )}
        <div id="receipt-content" style={{ width: '72mm', margin: '0 auto', padding: '5mm 3mm', background: '#fff', color: '#000', borderRadius: '4px', fontFamily: "'Courier New', Courier, monospace", fontSize: '11px', lineHeight: 1.45 }}>
          {buildReceiptLines(transaction, store, currencySymbol).map((l, i) => {
            if (l.type === 'rule') return <div key={i} style={{ borderTop: '1px dashed #777', margin: '6px 0' }} />;
            const big = l.type === 'title';
            const centred = big || l.type === 'center';
            return (
              <div key={i} style={{ display: 'flex', justifyContent: centred ? 'center' : 'space-between', gap: '8px', textAlign: centred ? 'center' : 'left', fontWeight: big || l.type === 'bold' ? 700 : 400, fontSize: big ? '15px' : l.type === 'bold' ? '13px' : undefined, whiteSpace: 'pre-wrap' }}>
                <span>{l.text}</span>{l.value !== undefined && <span style={{ whiteSpace: 'nowrap' }}>{l.value}</span>}
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '16px' }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={onPrint}>🖨 Print Receipt</button>
          <button className="btn btn-ghost" style={{ flex: 1 }} onClick={onClose} autoFocus>Close</button>
        </div>
      </div>
    </Modal>
  );
}
