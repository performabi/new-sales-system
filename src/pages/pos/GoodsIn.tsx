import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/appStore';
import PinPrompt from '../../components/Pos/PinPrompt';
import NumPad from '../../components/Pos/NumPad';
import { cleanNumber } from '../../lib/math';

export default function GoodsIn() {
  const { pendingPOs, pendingPOsLoading, fetchPendingPOs, receiveDelivery } = useAppStore();

  const storeId = sessionStorage.getItem('pos_store_id');
  const storeName = sessionStorage.getItem('pos_store_name') || 'Store';

  const [selectedPO, setSelectedPO] = useState<string | null>(null);
  const [receivedQty, setReceivedQty] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string | null>(null); // the line the keypad types into
  const [deliveredDate, setDeliveredDate] = useState('');
  const [batch, setBatch] = useState<Record<string, { code?: string; use_by?: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPin, setShowPin] = useState(false);

  useEffect(() => {
    if (storeId) {
      fetchPendingPOs(storeId);
    }
  }, [storeId, fetchPendingPOs]);

  const openPO = pendingPOs.find((po: any) => po.po_id === selectedPO) as any;
  const openItems = (openPO?.purchase_order_items || []) as any[];

  const handleSelectPO = (poId: string) => {
    setSelectedPO(poId);
    setActive(null);
    setReceivedQty({});
    setBatch({});
    setError(null);
    setDeliveredDate('');
  };

  const handleQtyChange = (pluId: string, max: number, val: string) => {
    const typed = cleanNumber(val, 3);
    setReceivedQty((prev) => ({ ...prev, [pluId]: Number(typed) > max ? String(Math.max(0, max)) : typed }));
  };

  const submit = async (pin: string) => {
    if (!selectedPO) return;
    const items = Object.entries(receivedQty)
      .filter(([, qty]) => Number(qty) > 0)
      .map(([plu_id, qty]) => ({ plu_id, qty_received: Number(qty), batch_code: batch[plu_id]?.code?.trim() || undefined, use_by: batch[plu_id]?.use_by || undefined }));
    if (items.length === 0) return;
    setSubmitting(true);
    const { error } = await receiveDelivery(selectedPO, items, pin, deliveredDate || undefined);
    setSubmitting(false);
    setError(error);
    if (error) return;
    setSelectedPO(null);
    setBatch({});
    setReceivedQty({});
    setDeliveredDate('');
    fetchPendingPOs(storeId!);
  };

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h2>Goods In</h2>
        <p style={{ color: 'var(--text-muted)', marginTop: '4px' }}>Receive deliveries for {storeName}</p>
      </div>

      {pendingPOsLoading ? (
        <div className="loading-spinner"><div className="spinner"></div></div>
      ) : pendingPOs.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
          No pending deliveries.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: selectedPO ? '1fr 1.5fr' : '1fr', gap: '20px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <h4>Pending Purchase Orders</h4>
            {pendingPOs.map((po: any) => (
              <div
                key={po.po_id}
                className="card"
                style={{
                  padding: '14px 18px',
                  cursor: 'pointer',
                  borderColor: selectedPO === po.po_id ? 'var(--primary)' : 'var(--border-light)',
                }}
                onClick={() => handleSelectPO(po.po_id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <strong style={{ color: 'var(--text-primary)' }}>{po.po_number || po.po_id.slice(0, 8)}</strong>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                      {po.suppliers?.name || 'Unknown Supplier'} · {(po.purchase_order_items || []).length} items
                    </div>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    {new Date(po.created_at).toLocaleDateString('en-GB')}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {selectedPO && openPO && (
            <div className="card" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h4 style={{ margin: 0 }}>{openPO.po_number || 'Purchase Order'}</h4>
                <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{openPO.suppliers?.name}</span>
              </div>

              <div className="form-group" style={{ marginBottom: '16px', maxWidth: '240px' }}>
                <label className="form-label">Delivered On (optional)</label>
                <input
                  type="date"
                  className="form-input"
                  value={deliveredDate}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setDeliveredDate(e.target.value)}
                />
                <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                  Leave blank to use today's date.
                </p>
              </div>

              <table className="data-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>PLU #</th>
                    <th>Ordered</th>
                    <th>Received</th>
                    <th>Now</th>
                    <th>Batch number</th>
                    <th>Use by</th>
                  </tr>
                </thead>
                <tbody>
                  {openItems.map((item: any) => (
                    <tr key={item.plu_id}>
                      <td>{item.plu?.name || 'Item'}</td>
                      <td style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{item.plu?.plu_number || '—'}</td>
                      <td>{item.quantity_ordered}</td>
                      <td>{item.quantity_received || 0}</td>
                      <td>
                        <input
                          className="form-input"
                          type="text"
                          inputMode="none"
                          autoComplete="off"
                          aria-label={`Quantity received of ${item.plu?.name}`}
                          onFocus={() => setActive(item.plu_id)}
                          style={{ width: '70px', padding: '4px 8px' }}
                          value={receivedQty[item.plu_id] ?? ''}
                          onChange={(e) => handleQtyChange(item.plu_id, item.quantity_ordered - (item.quantity_received || 0), e.target.value)}
                          placeholder="0"
                        />
                      </td>
                      <td><input className="form-input" style={{ width: '130px', padding: '4px 8px' }} maxLength={80} aria-label={`Batch number for ${item.plu?.name}`} placeholder="From the label" value={batch[item.plu_id]?.code ?? ''} onChange={(e) => setBatch({ ...batch, [item.plu_id]: { ...batch[item.plu_id], code: e.target.value } })} /></td>
                      <td><input className="form-input" type="date" style={{ width: '140px', padding: '4px 8px' }} aria-label={`Use-by date for ${item.plu?.name}`} value={batch[item.plu_id]?.use_by ?? ''} onChange={(e) => setBatch({ ...batch, [item.plu_id]: { ...batch[item.plu_id], use_by: e.target.value } })} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {active && (() => {
                const line = openItems.find((i: any) => i.plu_id === active);
                return line ? (<><p style={{ textAlign: 'center', marginTop: '10px' }}>Quantity of {line.plu?.name}</p>
                  <NumPad value={receivedQty[active] ?? ''} decimals={3} label="Quantity keypad" onChange={(v) => handleQtyChange(active, line.quantity_ordered - (line.quantity_received || 0), v)} /></>) : null;
              })()}

              {error && <p role="alert" style={{ color: 'var(--error)', marginTop: '12px' }}>{error}</p>}
              <button
                className="btn btn-primary"
                style={{ marginTop: '16px', width: '100%' }}
                onClick={() => setShowPin(true)}
                disabled={submitting || Object.values(receivedQty).every((q) => !(Number(q) > 0))}
              >
                {submitting ? 'Processing…' : 'Confirm Receive'}
              </button>
            </div>
          )}
        </div>
      )}

      <PinPrompt
        isOpen={showPin}
        onClose={() => setShowPin(false)}
        onSuccess={(_u, enteredPin) => { setShowPin(false); void submit(enteredPin); }}
        title="Enter staff PIN to confirm receipt"
      />
    </div>
  );
}
