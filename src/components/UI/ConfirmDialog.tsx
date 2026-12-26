import Modal from './Modal';

interface Props { title: string; message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void }

/** A yes or no question with buttons big enough for a touchscreen. */
export default function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }: Props) {
  return (
    <Modal isOpen onClose={onCancel} title={title}>
      <p style={{ marginBottom: '20px' }}>{message}</p>
      <div style={{ display: 'flex', gap: '12px' }}>
        <button type="button" className="btn btn-ghost" style={{ flex: 1, minHeight: '56px' }} onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-danger" style={{ flex: 1, minHeight: '56px' }} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}
