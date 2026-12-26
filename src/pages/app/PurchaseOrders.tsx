// src/pages/PurchaseOrders.tsx
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAppStore } from '../../store/appStore';
import { useAuthStore } from '../../store/authStore';
import DataTable from '../../components/UI/DataTable';
import { formatCurrency } from '../../lib/formatCurrency';
import { purchaseOrderHtml } from '../../lib/poPrint';
import SuggestionCard from '../../components/PurchaseOrders/SuggestionCard';
import { lineCost, type Line } from '../../lib/poLines';
import OrderModal from '../../components/PurchaseOrders/OrderModal';

export default function PurchaseOrders() {
  const navigate = useNavigate();
  const { slug } = useParams();
  const {
    purchaseOrders, purchaseOrdersLoading, fetchPurchaseOrders,
    lockPurchaseOrder, fetchSuppliers, suppliers,
    stores, fetchStores, users, fetchUsers,
    poSuggestions, poSuggestionsLoading, fetchPoSuggestions, clearSuggestions,
    savePoDraft,
  } = useAppStore();
  const profile = useAuthStore((s) => s.profile);
  const companies = useAuthStore((s) => s.companies);
  const support = useAuthStore((s) => s.support);
  const [openPo, setOpenPo] = useState<string | null>(null);

  const [selectedStoreId, setSelectedStoreId] = useState('');
  const [edited, setEdited] = useState<Record<string, Line[]>>({});
  const [creating, setCreating] = useState(false);
  const [storeFilter, setStoreFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');

  useEffect(() => {
    fetchPurchaseOrders();
    fetchSuppliers();
    fetchStores();
    fetchUsers();
  }, [fetchPurchaseOrders, fetchSuppliers, fetchStores, fetchUsers]);

  const [generated, setGenerated] = useState<string | null>(null);
  const handleGenerate = () => {
    if (!selectedStoreId) return;
    setGenerated(selectedStoreId);
    setEdited({});
    clearSuggestions();
    fetchPoSuggestions(selectedStoreId);
  };

  // What will be ordered: the suggestion until a line is changed
  const linesFor = (sug: (typeof poSuggestions)[number]): Line[] => edited[sug.supplier_id] ?? sug.items.map((i) => ({ plu_id: i.plu_id, qty: String(i.suggested_qty) }));

  const handleCreateDrafts = async () => {
    if (!selectedStoreId) return;
    setCreating(true);
    let hasError = false;
    for (const sug of poSuggestions) {
      const lines = linesFor(sug).filter((l) => Number(l.qty) > 0);
      const items = lines.map((l) => ({ plu_id: l.plu_id, quantity_ordered: Number(l.qty), cost_price_at_order: 0 })); // the server takes the supplier's price
      const lead = Math.max(0, ...[...sug.items, ...sug.others].filter((i) => lines.some((l) => l.plu_id === i.plu_id)).map((i) => i.lead_time_days));
      const due = new Date(Date.now() + lead * 86_400_000).toLocaleDateString('en-CA'); // YYYY-MM-DD
      if (items.length === 0) continue;
      const result = await savePoDraft({
        supplier_id: sug.supplier_id,
        store_id: selectedStoreId,
        items,
        created_by: profile?.user_id,
        expected_delivery_date: due,
      });
      if (result.error) {
        hasError = true;
        break;
      }
    }
    setCreating(false);
    if (!hasError) {
      clearSuggestions();
      setSelectedStoreId('');
    }
  };

  const handlePrint = (po: any) => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) return;
    const company = support?.name ?? companies.find((c) => c.slug === slug)?.name ?? '';
    printWindow.document.write(purchaseOrderHtml(po, suppliers.find((s) => s.supplier_id === po.supplier_id), company));
    printWindow.document.close();
    printWindow.print();
  };

  const handleLock = async (poId: string) => {
    if (confirm('Finalize and lock this PO? This will finalize the items list and move status to Ordered.')) {
      await lockPurchaseOrder(poId);
    }
  };

  const columns = [
    { key: 'po_number', label: 'PO Number' },
    { key: 'store_name_po', label: 'Store' },
    { key: 'supplier_name', label: 'Supplier' },
    { key: 'created_date', label: 'Creation Date' },
    { key: 'created_by_name', label: 'Created By' },
    { key: 'items_total', label: 'Items' },
    { key: 'items_lines', label: 'Lines' },
    { key: 'expected_delivery', label: 'Expected Delivery' },
    { key: 'delivered_date', label: 'Delivered' },
    { key: 'status', label: 'Status' },
    { key: 'received_date', label: 'Goods-In Date' },
    { key: 'received_by_name', label: 'Goods-In User' },
    { key: 'total_cost', label: 'Total Cost' },
    { key: 'actions', label: 'Actions' },
  ];

  const userName = (id: string | null | undefined) => users.find((u) => u.user_id === id)?.full_name ?? '—';

  const filteredPo = purchaseOrders.filter((po) => {
    if (storeFilter && po.store_id !== storeFilter) return false;
    const createdAt = new Date(po.created_at).getTime();
    if (dateFrom && createdAt < new Date(`${dateFrom}T00:00:00`).getTime()) return false;
    if (dateTo && createdAt > new Date(`${dateTo}T23:59:59`).getTime()) return false;
    if (supplierFilter.trim() && !(po.suppliers?.name ?? '').toLowerCase().includes(supplierFilter.trim().toLowerCase())) return false;
    return true;
  });

  const tableData = filteredPo.map((po) => {
    const items = po.purchase_order_items ?? [];
    const itemsTotal = items.reduce((sum, i) => sum + Number(i.quantity_ordered || 0), 0);
    return {
      ...po,
      store_name_po: po.stores?.name || '—',
      supplier_name: po.suppliers?.name || 'Unknown',
      created_date: new Date(po.created_at).toLocaleDateString(),
      created_by_name: userName(po.created_by),
      items_total: itemsTotal,
      items_lines: items.length,
      expected_delivery: po.expected_delivery_date ? new Date(po.expected_delivery_date).toLocaleDateString() : '—',
      delivered_date: po.delivered_date ? new Date(po.delivered_date).toLocaleDateString() : '—',
      received_date: po.received_at ? new Date(po.received_at).toLocaleDateString() : '—',
      received_by_name: userName(po.received_by),
      status: <span className={`badge badge-${po.status === 'draft' ? 'warning' : 'success'}`}>{po.status.toUpperCase()}</span>,
      total_cost: formatCurrency(po.total_cost),
      actions: (
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => setOpenPo(po.po_id)}>{po.status === 'draft' ? 'View / Edit' : 'View'}</button>
          <button className="btn btn-secondary btn-sm" onClick={() => handlePrint(po)}>🖨️ PDF / Print</button>
          {po.status === 'draft' && (
            <button className="btn btn-primary btn-sm" onClick={() => handleLock(po.po_id)}>🔒 Finalize & Lock</button>
          )}
        </div>
      ),
    };
  });

  const totalSuggestedCost = poSuggestions.reduce((sum, s) => sum + lineCost(s, linesFor(s)), 0);
  const orderCount = poSuggestions.filter((s) => linesFor(s).some((l) => Number(l.qty) > 0)).length;

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1>Purchase Orders</h1>
          <p style={{ color: 'var(--text-muted)' }}>Confirm pending cumulative drafts and download formatted PO PDFs.</p>
        </div>
      </div>

      {/* Auto-Suggestion Section */}
      <div className="card" style={{ marginBottom: '28px' }}>
        <h3 style={{ marginBottom: '16px' }}>📊 Auto-Suggest Reorder Quantities</h3>
        <div className="filter-bar" style={{ marginBottom: poSuggestions.length === 0 ? 0 : '20px' }}>
          <div className="filter-group" style={{ minWidth: '240px' }}>
            <label className="filter-label">Target Store</label>
            <select
              className="form-select"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
            >
              <option value="">— Select Store —</option>
              {stores.map((s) => (
                <option key={s.store_id} value={s.store_id}>{s.name}</option>
              ))}
            </select>
          </div>
          <button className="btn btn-primary" onClick={handleGenerate} disabled={!selectedStoreId || poSuggestionsLoading}>
            {poSuggestionsLoading ? 'Generating…' : 'Generate Suggestions'}
          </button>
          {poSuggestions.length > 0 && (
            <button className="btn btn-ghost" onClick={clearSuggestions}>Clear</button>
          )}
        </div>

        {poSuggestionsLoading && (
          <div className="loading-spinner"><div className="spinner"></div></div>
        )}

        {!poSuggestionsLoading && poSuggestions.length === 0 && generated && generated === selectedStoreId && (
          <p role="status" style={{ marginTop: '12px', color: 'var(--text-muted)' }}>No supplier has a preferred product yet. Set one in Setup, then Suppliers.</p>
        )}

        {poSuggestions.length > 0 && !poSuggestionsLoading && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                {orderCount} supplier{orderCount === 1 ? '' : 's'} · {poSuggestions.reduce((c, s) => c + linesFor(s).length, 0)} lines · Total: {formatCurrency(totalSuggestedCost)}
              </span>
              <button className="btn btn-primary" onClick={handleCreateDrafts} disabled={creating || !orderCount}>
                {creating ? 'Creating Drafts…' : `Create Draft PO${orderCount > 1 ? 's' : ''}`}
              </button>
            </div>

            {poSuggestions.map((sug) => (
              <SuggestionCard key={sug.supplier_id} sug={sug} lines={linesFor(sug)} onChange={(lines) => setEdited((all) => ({ ...all, [sug.supplier_id]: lines }))} />
            ))}
          </>
        )}
      </div>

      {/* Manual PO Creation */}
      <div className="card" style={{ marginBottom: '28px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ marginBottom: '4px' }}>✍️ Manual Purchase Order</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Create a PO from scratch by selecting items individually.</p>
          </div>
          <button className="btn btn-primary" onClick={() => navigate(`/app/${slug}/inventory/purchase-orders/create`)}>+ New Manual PO</button>
        </div>
      </div>

      {/* Existing PO List */}
      <div className="filter-bar" style={{ marginBottom: '20px' }}>
        <div className="filter-group" style={{ minWidth: '200px' }}>
          <label className="filter-label">Store</label>
          <select className="form-select" value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)}>
            <option value="">All Stores</option>
            {stores.map((s) => (
              <option key={s.store_id} value={s.store_id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div className="filter-group" style={{ minWidth: '160px' }}>
          <label className="filter-label">From</label>
          <input type="date" className="form-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        </div>
        <div className="filter-group" style={{ minWidth: '160px' }}>
          <label className="filter-label">To</label>
          <input type="date" className="form-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        </div>
        <div className="filter-group" style={{ minWidth: '220px' }}>
          <label className="filter-label">Supplier (contains)</label>
          <input
            type="text"
            className="form-input"
            placeholder="Type to filter supplier…"
            value={supplierFilter}
            onChange={(e) => setSupplierFilter(e.target.value)}
          />
        </div>
        <div style={{ alignSelf: 'flex-end', paddingBottom: '4px' }}>
          <span style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>{tableData.length} order{tableData.length !== 1 ? 's' : ''}</span>
        </div>
      </div>

      {purchaseOrdersLoading ? (
        <div className="loading-spinner"><div className="spinner"></div></div>
      ) : (
        <DataTable columns={columns} data={tableData} emptyMessage="No purchase orders generated." />
      )}
      {openPo && <OrderModal poId={openPo} onClose={() => setOpenPo(null)} onSaved={() => void fetchPurchaseOrders()} />}
    </div>
  );
}
