import { useEffect, useState, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAppStore } from '../../store/appStore';
import { apiFetch } from '../../lib/api';
import { deviceManager } from '../../devices/DeviceManager';
import { printHtml } from '../../lib/printHtml';
import { packLines, packPage, receiptPage } from '../../lib/tickets';
import { useLabels } from '../../components/Labels/useLabels';
import { missingAllergens, NO_LABEL, scaleBarcode } from '../../lib/labelDesign';
import { withWeights, type ReceiptTx, buildReceiptLines, type ReceiptStore } from '../../devices/escpos';
import LoyaltyPrompt from '../../components/Pos/LoyaltyPrompt';
import { desktop } from '../../devices/desktop';
import { round2, round3, basketTotals, qtyPriceTotal } from '../../lib/math';
import { buildPosUrl } from '../../lib/posUrl';
import { labelLine, readLabel, sameProductNumber, type LabelFormat } from '../../lib/scaleLabel';
import { POS_NAV as NAV_ITEMS } from '../../lib/posNav';
import AllergenLookup from '../../components/Pos/AllergenLookup';
import CategoryBar from '../../components/Pos/CategoryBar';
import PluGrid from '../../components/Pos/PluGrid';
import ScanInput from '../../components/Pos/ScanInput';
import WeightMonitor from '../../components/Pos/WeightMonitor';
import BasketPanel from '../../components/Pos/BasketPanel';
import PaymentModal from '../../components/Pos/PaymentModal';
import WeightModal from '../../components/Pos/WeightModal';
import ReceiptModal from '../../components/Pos/ReceiptModal';
import TillNotificationBar from '../../components/Pos/TillNotificationBar';
import { useAuthStore } from '../../store/authStore';
import type { Plu } from '../../types';

export default function Till() {
  const storeId = sessionStorage.getItem('pos_store_id');
  const storeName = sessionStorage.getItem('pos_store_name') || 'Store';
  const navigate = useNavigate();
  const location = useLocation();
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const pluCategories = useAppStore((s) => s.pluCategories);
  const fetchPluCategories = useAppStore((s) => s.fetchPluCategories);
  const plusItems = useAppStore((s) => s.plusItems);
  const fetchPlus = useAppStore((s) => s.fetchPlus);
  const basketTabs = useAppStore((s) => s.basketTabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const openNewBasket = useAppStore((s) => s.openNewBasket);
  const addToBasket = useAppStore((s) => s.addToBasket);
  const createSale = useAppStore((s) => s.createSale);
  const addToast = useAppStore((s) => s.addToast);
  const setBasketLoyalty = useAppStore((s) => s.setBasketLoyalty);
  const lookupLoyaltyCard = useAppStore((s) => s.lookupLoyaltyCard);

  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [showPayment, setShowPayment] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [lastTransaction, setLastTransaction] = useState<any>(null);
  const [showPinPrompt, setShowPinPrompt] = useState(false);
  const [pinTitle, setPinTitle] = useState('');
  const [pinCallback, setPinCallback] = useState<((user: any, pin: string) => void) | null>(null);
  const [currencyConfig, setCurrencyConfig] = useState<any>(null);
  const [receiptStore, setReceiptStore] = useState<ReceiptStore>({ name: storeName });
  const [showLoyalty, setShowLoyalty] = useState(false);
  const [weightPlu, setWeightPlu] = useState<Plu | null>(null);
  const [labelFormat, setLabelFormat] = useState<LabelFormat | null>(null);
  const [showAllergens, setShowAllergens] = useState(false);
  const { labels, reload: reloadLabels } = useLabels(storeId || '');
  useEffect(() => { if (weightPlu) void reloadLabels(); }, [weightPlu, reloadLabels]);

  useEffect(() => {
    if (storeId) {
      fetchPluCategories();
      fetchPlus();
    }
    apiFetch('/api/settings/currency')
      .then((r) => r.json())
      .then((c) => setCurrencyConfig(c))
      .catch(() => {});
    apiFetch('/api/settings/scale-label')
      .then((r) => (r.ok ? r.json() : null))
      .then((f) => { if (f) setLabelFormat(f); })
      .catch(() => {});
    if (storeId) {
      apiFetch(`/api/settings/devices?store_id=${encodeURIComponent(storeId)}`)
        .then((r) => r.ok ? r.json() : null)
        .then((cfg) => { if (cfg) deviceManager.applyConfig(cfg); })
        .catch(() => {});
    }
    apiFetch(`/api/settings/receipt?store_id=${encodeURIComponent(storeId || '')}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => { if (s) setReceiptStore(s); })
      .catch(() => {});
    // Keep prices current on a till that is left open all day
    const refresh = setInterval(() => { fetchPlus(); fetchPluCategories(); }, 5 * 60_000);
    return () => clearInterval(refresh);
  }, [storeId, fetchPlus, fetchPluCategories]);

  const getEffectivePrice = useCallback((plu: Plu): number => {
    const storeNumber = sessionStorage.getItem('pos_store_number');
    if (!storeNumber) return plu.headoffice_price ?? 0;
    const storeKey = `store_${storeNumber}` as keyof Plu;
    const storePrice = plu[storeKey];
    if (typeof storePrice === 'number' && storePrice > 0) return storePrice;
    return plu.headoffice_price ?? 0;
  }, []);

  const filteredPlu = plusItems.filter((plu) => {
    if (activeCategory && plu.category_id !== activeCategory) return false;
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      if (!plu.name.toLowerCase().includes(q) && !plu.plu_number.toLowerCase().includes(q) && !(plu.ean || '').includes(q)) return false;
    }
    return true;
  });

  const handlePluSelect = (plu: Plu) => {
    if (!activeTabId) {
      setPinTitle('Enter PIN to open basket');
      setPinCallback(() => (user: any, pin: string) => {
        openNewBasket(user.user_id, user.full_name, pin);
        addBasketItem(plu);
      });
      setShowPinPrompt(true);
      return;
    }
    addBasketItem(plu);
  };

  const addBasketItem = (plu: Plu) => {
    const price = getEffectivePrice(plu);
    if (plu.uses_scale) {
      setWeightPlu(plu);
      return;
    }
    addToBasket({
      plu_id: plu.plu_id,
      name: plu.name,
      plu_number: plu.plu_number,
      unit_price: price,
      total_price: price,
      uses_scale: false,
      quantity: 1,
    });
  };

  const handleWeightConfirm = (kg: number) => {
    if (!weightPlu) return;
    const price = getEffectivePrice(weightPlu);
    addToBasket({
      plu_id: weightPlu.plu_id,
      name: weightPlu.name,
      plu_number: weightPlu.plu_number,
      unit_price: price,
      total_price: price * kg,
      uses_scale: true,
      quantity: kg,
    });
    setWeightPlu(null);
  };

  const printLabel = async (kg: number): Promise<string | null> => {
    if (!weightPlu) return null;
    const price = getEffectivePrice(weightPlu);
    const total = qtyPriceTotal(kg, price);
    const details = labels.products[weightPlu.plu_id] ?? NO_LABEL;
    const missing = details.ingredients ? missingAllergens(weightPlu.allergens, details.ingredients) : [];
    if (missing.length) return `No label: the ingredients do not name ${missing.join(', ')}. Ask a manager to fix them in PLU, under Label.`;
    const d = labels.design;
    const pack = {
      name: weightPlu.name, kg, price_per_kg: price, total, packed: new Date(), details, symbol,
      store: receiptStore.name || storeName, address: [receiptStore.address, receiptStore.postcode].filter(Boolean).join(', '),
      // Only when the till is set to read scale labels, or the barcode would not scan back
      barcode: labelFormat?.enabled ? scaleBarcode(labelFormat, weightPlu.plu_number, total, kg) : null,
    };
    if (d.pack_printer === 'receipt') {
      if (!deviceManager.canPrint) return 'No receipt printer is connected';
      const problem = await deviceManager.print(packLines(pack));
      if (problem) return `Printer: ${problem}`;
    } else {
      const problem = await printHtml(packPage(pack, d));
      if (problem) return problem;
    }
    if (pack.barcode) addToast('success', `Label printed: ${weightPlu.name}, ${kg.toFixed(3)} kg. Scan it to add it to the basket.`);
    else addToast('error', 'Label printed without a barcode. At head office, switch on Setup, then Scale Labels.');
    setWeightPlu(null); // ready for the scanner
    return null;
  };

  const addLabelled = (plu: Plu, line: { quantity: number; line_total?: number }) => {
    const price = getEffectivePrice(plu);
    addToBasket({ plu_id: plu.plu_id, name: plu.name, plu_number: plu.plu_number, unit_price: price, total_price: line.line_total ?? price * line.quantity, uses_scale: !!plu.uses_scale, quantity: line.quantity, line_total: line.line_total });
  };

  const handleScan = async (code: string): Promise<string | null> => {
    // A customer's loyalty card
    if (/^(loyalty:|LC-)/i.test(code)) {
      if (!activeTabId) return 'Open a basket first, then scan the loyalty card';
      const card = await lookupLoyaltyCard(code);
      if (!card) return 'Loyalty card not found';
      setBasketLoyalty(activeTabId, card.card_id, card.customer_name, Number(card.cashback_balance));
      return null;
    }
    // A pack weighed and labelled at the counter scale
    const label = readLabel(code, labelFormat);
    if (label && labelFormat) {
      const plu = plusItems.find((p) => sameProductNumber(p.plu_number, label.item));
      if (plu) {
        const line = labelLine(label, labelFormat, getEffectivePrice(plu), !!plu.uses_scale);
        if ('error' in line) return `${plu.name}: ${line.error}`;
        if (activeTabId) { addLabelled(plu, line); return null; }
        setPinTitle('Enter PIN to open basket');
        setPinCallback(() => (user: any, pin: string) => { openNewBasket(user.user_id, user.full_name, pin); addLabelled(plu, line); });
        setShowPinPrompt(true);
        return null;
      }
    }
    let plu = plusItems.find((p) => p.ean === code) ?? null;
    if (!plu) {
      try {
        const res = await apiFetch(`/api/plu/ean/${encodeURIComponent(code)}`);
        if (res.ok) plu = await res.json();
      } catch { /* offline: only the products already loaded */ }
    }
    if (!plu) return label ? `No product number ${label.item} (from the scale label)` : `No product for ${code}`;
    handlePluSelect(plu);
    return null;
  };

  const handleFinalise = () => {
    if (!basketTabs.find((t) => t.tabId === activeTabId)?.items.length) return;
    setShowPayment(true);
  };

  const handlePay = async (method: string, note?: string, amountTendered?: number): Promise<string | null> => {
    const tab = basketTabs.find((t) => t.tabId === activeTabId);
    if (!tab) return 'This basket is no longer open';
    const result = await createSale({
      client_sale_id: tab.saleId, // the same basket can never be charged twice
      store_id: storeId,
      staff_user_id: tab.staffUserId,
      pin: tab.staffPin || undefined,
      items: tab.items.map((i: any) => ({ plu_id: i.plu_id, plu_name: i.name, quantity: round3(i.quantity), unit_price: i.unit_price, line_total: i.line_total })),
      total_amount: basketTotals(tab).total,
      discount_amount: round2(tab.discount || 0),
      payment_method: method,
      payment_note: note || '',
      loyalty_card_id: tab.loyaltyCardId,
      cash_given: method === 'cash' ? amountTendered : undefined,
    });
    if (result.error) {
      if (/Price mismatch/.test(result.error)) { fetchPlus(); return 'A price has just changed. Remove that item and add it again.'; }
      return result.error;
    }
    setShowPayment(false);
    // The cashier's name and which lines were weighed, for the printed copy
    const sold = withWeights(result.transaction as ReceiptTx, plusItems);
    const receipt = { ...sold, served_by: tab.staffName };
    setLastTransaction(receipt);
    setShowReceipt(true);
    useAppStore.getState().closeBasket(tab.tabId);
    if (method === 'cash') {
      const problem = await deviceManager.openDrawer();
      if (problem) addToast('error', `Cash drawer: ${problem}`);
    }
    if (receiptStore.auto_print && deviceManager.canPrint) void printReceipt(receipt);
    return null;
  };

  const printReceipt = async (tx: ReceiptTx) => {
    const lines = buildReceiptLines(tx, receiptStore, symbol);
    if (deviceManager.canPrint) {
      const problem = await deviceManager.print(lines);
      if (problem) addToast('error', `Printer: ${problem}`);
      return;
    }
    if (desktop) { addToast('error', 'No receipt printer is set up. Open Devices to choose one.'); return; }
    void printHtml(receiptPage(lines, deviceManager.columns));
  };
  const handlePrint = () => { if (lastTransaction) void printReceipt(lastTransaction); };

  const handleAddLoyalty = () => setShowLoyalty(true);

  const handleNewTab = () => {
    setPinTitle('Enter PIN to open new tab');
    setPinCallback(() => (user: any, pin: string) => {
      openNewBasket(user.user_id, user.full_name, pin);
    });
    setShowPinPrompt(true);
  };

  const handlePinSuccess = (user: any, pin: string) => {
    setShowPinPrompt(false);
    pinCallback?.(user, pin);
    setPinCallback(null);
  };

  const symbol = currencyConfig?.symbol || '£';

  const activeTab = basketTabs.find((t) => t.tabId === activeTabId);
  const paymentTotal = activeTab ? basketTotals(activeTab).total : 0;

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden',
      background: 'var(--bg-primary)', color: 'var(--text-primary)',
    }}>
      {/* Scan Input */}
      <div style={{ flexShrink: 0 }}>
        <TillNotificationBar storeId={storeId} />
        <ScanInput onScan={handleScan} paused={showPayment || showLoyalty || showPinPrompt || showReceipt || showAllergens || !!weightPlu} />
      </div>

      {/* Category Bar */}
      <div style={{ flexShrink: 0 }}>
        <CategoryBar categories={pluCategories} activeCategory={activeCategory} onSelect={setActiveCategory} />
      </div>

      {/* Search */}
      <div style={{ padding: '4px 8px', flexShrink: 0 }}>
        <input
          type="text"
          placeholder="Search products…"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{
            width: '100%', padding: '8px 12px', borderRadius: '6px',
            border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(0,0,0,0.3)', color: '#fff',
          }}
        />
      </div>

      {/* Main area */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {/* Left column: Header → PLU Grid → Nav Footer */}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '8px 16px', background: 'linear-gradient(135deg, #004f6d, #088f8f)',
            borderBottom: '1px solid rgba(255,255,255,0.1)', flexShrink: 0,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>{storeName}</span>
              <span style={{ opacity: 0.4 }}>|</span>
              <span style={{ opacity: 0.7 }}>Till</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <span style={{ fontSize: '0.8rem', opacity: 0.85 }}>
                {now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
              </span>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, fontFamily: 'monospace' }}>
                {now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
              <button className="btn btn-ghost" style={{ fontSize: '0.75rem', padding: '4px 10px', border: '1px solid rgba(255,255,255,0.35)' }} onClick={() => setShowAllergens(true)}>Allergens</button>
              <WeightMonitor />
              <button
                className="btn btn-ghost"
                style={{ fontSize: '0.75rem', padding: '4px 10px', border: '1px solid rgba(255,255,255,0.35)' }}
                onClick={() => { void useAuthStore.getState().logout(); }}
              >
                Logout
              </button>
            </div>
          </div>
          <PluGrid items={filteredPlu} storeId={storeId} onSelect={handlePluSelect} getEffectivePrice={getEffectivePrice} />
          <nav style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-around',
            background: 'var(--bg-secondary)', borderTop: '1px solid var(--border-medium)',
            borderBottom: '1px solid var(--border-medium)', padding: '6px 0',
            flexShrink: 0,
          }}>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.path}
                className="btn btn-ghost"
                style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px',
                  padding: '4px 12px', borderRadius: '8px', fontSize: '0.7rem',
                  color: (location.pathname === item.path || location.pathname === buildPosUrl(null, null, item.path.replace(/^\/pos/, ''))) ? 'var(--primary)' : 'var(--text-muted)',
                  fontWeight: (location.pathname === item.path || location.pathname === buildPosUrl(null, null, item.path.replace(/^\/pos/, ''))) ? 600 : 400,
                  border: 'none', background: 'none', cursor: 'pointer',
                }}
                onClick={() => navigate(buildPosUrl(null, null, item.path.replace(/^\/pos/, '')))}
              >
                <span style={{ fontSize: '1.2rem' }}>{item.icon}</span>
                <span style={{ fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {item.label}
                </span>
              </button>
            ))}
          </nav>
        </div>
        {/* Right column: Basket Panel */}
        <div style={{ width: '360px', flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <BasketPanel
            onFinalise={handleFinalise}
            onAddLoyalty={handleAddLoyalty}
            onNewTab={handleNewTab}
            showPinPrompt={showPinPrompt}
            pinTitle={pinTitle}
            onPinSuccess={handlePinSuccess}
            onClosePin={() => { setShowPinPrompt(false); setPinCallback(null); }}
            currencySymbol={symbol}
          />
        </div>
      </div>

      {showPayment && activeTab && (
        <PaymentModal onClose={() => setShowPayment(false)} onPay={handlePay} total={paymentTotal} currencySymbol={symbol} />
      )}
      {showLoyalty && (
        <LoyaltyPrompt
          onClose={() => setShowLoyalty(false)}
          onFind={async (code) => {
            const card = await lookupLoyaltyCard(code);
            if (!card || !activeTabId) return false;
            setBasketLoyalty(activeTabId, card.card_id, card.customer_name, Number(card.cashback_balance));
            return true;
          }}
        />
      )}
      {showAllergens && <AllergenLookup items={plusItems} onClose={() => setShowAllergens(false)} />}
      {weightPlu && (
        <WeightModal plu={weightPlu} pricePerKg={getEffectivePrice(weightPlu)} currencySymbol={symbol} onConfirm={handleWeightConfirm} onCancel={() => setWeightPlu(null)} onPrintLabel={printLabel} />
      )}
      {showReceipt && lastTransaction && (
        <ReceiptModal onClose={() => setShowReceipt(false)} onPrint={handlePrint} transaction={lastTransaction} currencySymbol={symbol} store={receiptStore} />
      )}
    </div>
  );
}
