import { formatCurrency } from '../../lib/formatCurrency';
import type { DashboardFigures, TopItem } from '../../types';
import Donut from './Donut';

function TopItems({ title, items }: { title: string; items: TopItem[] }) {
  return (
    <div className="card" style={{ padding: '20px' }}>
      <h3 style={{ marginBottom: '12px' }}>{title}</h3>
      {items.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No sales in this period</p> : (
        <div style={{ overflow: 'auto', maxHeight: '420px' }}>
          <table className="data-table compact">
            <thead><tr><th>Pos.</th><th>Item</th><th className="num">Qty</th><th className="num">Value</th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.rank}><td>{i.rank}</td><td>{i.plu_name}</td><td className="num">{i.quantity}</td><td className="num">{formatCurrency(i.revenue)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** How the period divides between the stores, and what sold best. */
export default function StoreBreakdown({ figures, period }: { figures: DashboardFigures; period: string }) {
  const { stores } = figures;
  const noCost = Math.round(stores.reduce((t, s) => t + s.without_cost, 0) * 1000) / 1000;
  const slices = (key: 'sales' | 'cogs' | 'profit') => stores.map((s) => ({ name: s.name, value: s[key] }));
  return (
    <>
      <div className="panel-grid">
        <Donut title={`Sales by Store (${period})`} slices={slices('sales')} />
        <Donut title={`Cost of Goods by Store (${period})`} slices={slices('cogs')} />
        <Donut title={`Gross Profit by Store (${period})`} slices={slices('profit')} />
      </div>
      {noCost > 0 && (
        <p role="note" style={{ margin: '-8px 0 20px', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          {noCost} units or kg sold have no delivery cost on record, so cost of goods reads low and profit high. Receive deliveries in Goods In to fix this.
        </p>
      )}

      <div className="card" style={{ marginBottom: '20px', padding: '20px' }}>
        <h3 style={{ marginBottom: '12px' }}>Store Comparison ({period})</h3>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table compact">
            <thead><tr><th>Store</th><th className="num">Sales (tickets)</th><th className="num">Qty Sold</th><th className="num">Average Sale</th><th className="num">Total Sold</th><th className="num">Cost of Goods</th><th className="num">Gross Profit</th></tr></thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s.store_id}><td>{s.name}</td><td className="num">{s.count}</td><td className="num">{s.quantity}</td><td className="num">{formatCurrency(s.average)}</td><td className="num">{formatCurrency(s.sales)}</td><td className="num">{formatCurrency(s.cogs)}</td><td className="num">{formatCurrency(s.profit)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel-grid wide">
        <TopItems title={`Top 25 Items by Quantity (${period})`} items={figures.top_quantity} />
        <TopItems title={`Top 25 Items by Value (${period})`} items={figures.top_value} />
      </div>
    </>
  );
}
