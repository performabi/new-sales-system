import Modal from '../UI/Modal';
import ReceiptPaper from './ReceiptPaper';
import { buildReceiptLines, type ReceiptStore } from '../../devices/escpos';
import { deviceManager } from '../../devices/DeviceManager';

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
        <ReceiptPaper columns={deviceManager.columns} lines={buildReceiptLines(transaction, store, currencySymbol)} />
        <div style={{ display: 'flex', gap: '8px', marginTop: '16px' }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={onPrint}>🖨 Print Receipt</button>
          <button className="btn btn-ghost" style={{ flex: 1 }} onClick={onClose} autoFocus>Close</button>
        </div>
      </div>
    </Modal>
  );
}
