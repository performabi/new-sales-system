import { useState } from 'react';
import { useAppStore } from '../../store/appStore';
import { basketTotals, qtyPriceTotal } from '../../lib/math';
import { getCurrencySymbol } from '../../lib/formatCurrency';
import PinPrompt from './PinPrompt';
import NumPad from './NumPad';
import { cleanNumber } from '../../lib/math';
import ConfirmDialog from '../UI/ConfirmDialog';
import Modal from '../UI/Modal';

interface BasketPanelProps {
  onFinalise: () => void;
  onAddLoyalty: () => void;
  onNewTab: () => void;
  showPinPrompt: boolean;
  pinTitle: string;
  onPinSuccess: (user: any, pin: string) => void;
  onClosePin: () => void;
  currencySymbol?: string;
}

/** Cashback to spend, typed on the keypad or a keyboard. */
function DiscountInput({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const shown = Number(typed || 0) === value ? typed : value ? String(value) : '';
  const set = (raw: string) => {
    const t = cleanNumber(raw, 2);
    const over = Number(t) > max;
    setTyped(over ? String(max) : t);
    onChange(Math.max(0, over ? max : Number(t) || 0));
  };
  return (
    <>
      <input type="text" inputMode="none" autoComplete="off" aria-label="Cashback to use" placeholder="0" value={shown} onClick={() => setOpen(!open)} onChange={(e) => set(e.target.value)}
        style={{ width: '80px', padding: '4px 8px', borderRadius: '4px', border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(0,0,0,0.3)', color: '#fff', fontFamily: 'monospace' }} />
      {open && (
        <Modal isOpen onClose={() => setOpen(false)} title="Cashback to Use">
          <p style={{ textAlign: 'center', fontSize: '1.6rem', fontFamily: 'monospace' }}>{shown || '0'}</p>
          <NumPad value={shown} onChange={set} decimals={2} label="Cashback keypad" />
          <button type="button" className="btn btn-primary" style={{ width: '100%', marginTop: '10px' }} onClick={() => setOpen(false)}>Done</button>
        </Modal>
      )}
    </>
  );
}

export default function BasketPanel({ onFinalise, onAddLoyalty, onNewTab, showPinPrompt, pinTitle, onPinSuccess, onClosePin, currencySymbol = getCurrencySymbol() }: BasketPanelProps) {
  const [clearing, setClearing] = useState<string | null>(null);
  const basketTabs = useAppStore((s) => s.basketTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const switchBasket = useAppStore((s) => s.switchBasket);
  const closeBasket = useAppStore((s) => s.closeBasket);
  const updateBasketItemQty = useAppStore((s) => s.updateBasketItemQty);
  const removeFromBasket = useAppStore((s) => s.removeFromBasket);
  const setBasketDiscount = useAppStore((s) => s.setBasketDiscount);

  const activeTab = basketTabs.find((t) => t.tabId === activeTabId);

  const { subtotal, discount, total } = basketTotals(activeTab ?? { items: [] });

  return (
    <div style={{
      width: '360px', display: 'flex', flexDirection: 'column',
      background: 'rgba(0,0,0,0.2)', borderRadius: '8px', flex: 1, minHeight: 0,
    }}>
      {/* Basket tabs */}
      <div style={{ display: 'flex', gap: '4px', padding: '8px 8px 0', overflowX: 'auto', flexShrink: 0 }}>
        {basketTabs.map((tab) => (
          <div key={tab.tabId} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              className={`btn ${tab.tabId === activeTabId ? 'btn-primary' : 'btn-ghost'}`}
              style={{ padding: '4px 10px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
              onClick={() => switchBasket(tab.tabId)}
            >
              {tab.staffName}
            </button>
            <button
              className="btn btn-ghost"
              style={{ padding: '2px 6px', fontSize: '0.7rem', color: 'var(--error)', opacity: 0.6 }}
              aria-label={`Close ${tab.staffName}'s basket`}
              onClick={() => { if (tab.items.length) setClearing(tab.tabId); else closeBasket(tab.tabId); }}
            >
              ✕
            </button>
          </div>
        ))}
        <button
          className="btn btn-ghost"
          style={{ padding: '4px 10px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
          onClick={() => onNewTab()}
        >
          + New
        </button>
      </div>

      {/* Items */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px', minHeight: 0 }}>
        {!activeTab && (
          <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            Open a basket tab to start
          </div>
        )}
        {activeTab?.items.map((item: any) => (
          <div key={item.lineId} style={{
            display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 4px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
          }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.name}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                {currencySymbol}{item.unit_price.toFixed(2)} × {item.uses_scale ? `${item.quantity.toFixed(3)} kg` : item.quantity}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <button
                className="btn btn-ghost"
                style={{ padding: '2px 8px', fontSize: '0.8rem', visibility: item.line_total === undefined ? 'visible' : 'hidden' }}
                onClick={() => updateBasketItemQty(item.lineId, item.quantity - (item.uses_scale ? 0.001 : 1))}
              >
                −
              </button>
              <span style={{ minWidth: item.uses_scale ? '52px' : '24px', textAlign: 'center', fontFamily: 'monospace' }}>
                {item.uses_scale ? item.quantity.toFixed(3) : item.quantity}
              </span>
              <button
                className="btn btn-ghost"
                style={{ padding: '2px 8px', fontSize: '0.8rem', visibility: item.line_total === undefined ? 'visible' : 'hidden' }}
                onClick={() => updateBasketItemQty(item.lineId, item.quantity + (item.uses_scale ? 0.001 : 1))}
              >
                +
              </button>
            </div>
            <div style={{ fontFamily: 'monospace', fontWeight: 700, minWidth: '60px', textAlign: 'right' }}>
              {currencySymbol}{(item.line_total ?? qtyPriceTotal(item.quantity, item.unit_price)).toFixed(2)}
            </div>
            <button
              className="btn btn-ghost"
              style={{ padding: '2px 6px', fontSize: '0.7rem', color: 'var(--error)', opacity: 0.5 }}
              onClick={() => removeFromBasket(item.lineId)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {/* Summary */}
      <div style={{ padding: '12px', borderTop: '1px solid rgba(255,255,255,0.1)', flexShrink: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', marginBottom: '4px' }}>
          <span>Subtotal</span>
          <span>{currencySymbol}{subtotal.toFixed(2)}</span>
        </div>
        {discount > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: 'var(--accent)' }}>
            <span>Discount</span>
            <span>-{currencySymbol}{discount.toFixed(2)}</span>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.15rem', fontWeight: 700, margin: '8px 0' }}>
          <span>Total</span>
          <span>{currencySymbol}{total.toFixed(2)}</span>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={onFinalise} disabled={!activeTab?.items.length}>
            Pay {currencySymbol}{total.toFixed(2)}
          </button>
        </div>
        {activeTab && activeTab.loyaltyCustomerName && (
          <div style={{ marginTop: '8px', padding: '8px', background: 'rgba(103,255,166,0.1)', borderRadius: '6px', fontSize: '0.8rem' }}>
            <div><strong>{activeTab.loyaltyCustomerName}</strong></div>
            <div>Cashback: {currencySymbol}{activeTab.loyaltyCashback.toFixed(2)}</div>
            <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>Discount:</span>
              <DiscountInput key={activeTab.tabId} value={discount} max={Math.min(subtotal, activeTab.loyaltyCashback)} onChange={(v) => setBasketDiscount(activeTab.tabId, v)} />
              <span>max {currencySymbol}{activeTab.loyaltyCashback.toFixed(2)}</span>
            </div>
          </div>
        )}
        {activeTab && !activeTab.loyaltyCustomerName && (
          <button className="btn btn-ghost" style={{ width: '100%', marginTop: '4px', fontSize: '0.8rem' }} onClick={onAddLoyalty}>
            + Add Loyalty Card
          </button>
        )}

        {activeTab && activeTab.loyaltyCustomerName && (
          <button
            className="btn btn-ghost"
            style={{ width: '100%', marginTop: '4px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}
            onClick={() => {
              setBasketDiscount(activeTab.tabId, 0);
              useAppStore.getState().setBasketLoyalty(activeTab.tabId, null as any, null as any, 0);
            }}
          >
            Remove Loyalty
          </button>
        )}
      </div>

      {clearing && <ConfirmDialog title="Clear This Basket?" message="Everything in it is removed." confirmLabel="Clear Basket"
        onCancel={() => setClearing(null)} onConfirm={() => { closeBasket(clearing); setClearing(null); }} />}
      <PinPrompt isOpen={showPinPrompt} onClose={onClosePin} onSuccess={onPinSuccess} title={pinTitle} />
    </div>
  );
}
