import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';

import AppLayout from '../components/Layout/AppLayout';
import TerminalLayout from '../components/Layout/TerminalLayout';
import ForceChangePassword from '../components/Auth/ForceChangePassword';

import Landing from '../pages/Landing';
import ResetPassword from '../pages/ResetPassword';



import { desktop } from '../devices/desktop';

/** Each page is downloaded when it is first opened. If a new version went live in the
 *  meantime, the old file is gone, so the site reloads once to pick up the new one. */
function page(load: () => Promise<{ default: React.ComponentType<any> }>) {
  return lazy(() => load().then((m) => { sessionStorage.removeItem('reloaded'); return m; }, (e) => {
    if (!sessionStorage.getItem('reloaded')) { sessionStorage.setItem('reloaded', '1'); window.location.reload(); return new Promise<never>(() => {}); }
    throw e;
  }));
}

const AdminLayout = page(() => import('../pages/admin/AdminLayout'));
const TenantSelect = page(() => import('../pages/TenantSelect'));
const AdminDashboard = page(() => import('../pages/admin/Dashboard'));
const AdminTenants = page(() => import('../pages/admin/Tenants'));
const AdminTenantProvision = page(() => import('../pages/admin/TenantProvision'));
const AdminSuperUsers = page(() => import('../pages/admin/SuperUsers'));
const AdminHealth = page(() => import('../pages/admin/Health'));
const AdminActivity = page(() => import('../pages/admin/Activity'));
const AdminPlans = page(() => import('../pages/admin/Plans'));
const AdminSettings = page(() => import('../pages/admin/Settings'));
const AdminTenantDetail = page(() => import('../pages/admin/TenantDetail'));
const Dashboard = page(() => import('../pages/app/Dashboard'));
const Stores = page(() => import('../pages/app/Stores'));
const Users = page(() => import('../pages/app/Users'));
const Inventory = page(() => import('../pages/app/Inventory'));
const Plu = page(() => import('../pages/app/Plu'));
const PluCategories = page(() => import('../pages/app/PluCategories'));
const ItemSizing = page(() => import('../pages/app/ItemSizing'));
const Logbook = page(() => import('../pages/app/Logbook'));
const Suppliers = page(() => import('../pages/app/Suppliers'));
const PurchaseOrders = page(() => import('../pages/app/PurchaseOrders'));
const PurchaseOrderCreate = page(() => import('../pages/app/PurchaseOrderCreate'));
const StoreChecklists = page(() => import('../pages/app/StoreChecklists'));
const CurrencyConfig = page(() => import('../pages/app/CurrencyConfig'));
const CashbackConfig = page(() => import('../pages/app/CashbackConfig'));
const DeviceSettings = page(() => import('../pages/app/DeviceSettings'));
const ShelfLabels = page(() => import('../pages/app/ShelfLabels'));
const ReceiptSettings = page(() => import('../pages/app/ReceiptSettings'));
const LoyaltyCards = page(() => import('../pages/app/LoyaltyCards'));
const LoyaltyNotifications = page(() => import('../pages/app/LoyaltyNotifications'));
const Sales = page(() => import('../pages/app/Sales'));
const CashUps = page(() => import('../pages/app/CashUps'));
const Batches = page(() => import('../pages/app/Batches'));
const ScaleLabels = page(() => import('../pages/app/ScaleLabels'));
const Reporting = page(() => import('../pages/app/Reporting'));
const PosDashboard = page(() => import('../pages/pos/Dashboard'));
const Start = page(() => import('../pages/Start'));
const OpenTill = page(() => import('../pages/OpenTill'));
const PosEntry = page(() => import('../pages/pos/PosEntry'));
const PosCashUp = page(() => import('../pages/pos/CashUp'));
const PosClock = page(() => import('../pages/pos/Clock'));
const PosChecklists = page(() => import('../pages/pos/Checklists'));
const PosGoodsIn = page(() => import('../pages/pos/GoodsIn'));
const PosTill = page(() => import('../pages/pos/Till'));
const PosTransactions = page(() => import('../pages/pos/Transactions'));
const PosDevices = page(() => import('../pages/pos/Devices'));
const AdminDeviceCatalogue = page(() => import('../pages/admin/DeviceCatalogue'));
const LoyaltyRegister = page(() => import('../pages/loyalty/Register'));
const Faq = page(() => import('../pages/help/Faq'));
const Terms = page(() => import('../pages/help/Terms'));

function LoadingSpinner() {
  return (
    <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="spinner" style={{ borderColor: 'var(--border-medium)', borderTopColor: 'var(--primary)' }}></div>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, profile, loading, isRecoveryMode } = useAuthStore();

  if (loading) return <LoadingSpinner />;
  if (!session) return <Navigate to="/" replace />;
  if (isRecoveryMode) return <Navigate to="/reset-password" replace />;

  if (profile?.requires_password_change) {
    return <ForceChangePassword />;
  }

  return <>{children}</>;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { session, superUser, userType, loading, isRecoveryMode } = useAuthStore();

  if (loading) return <LoadingSpinner />;
  if (!session) return <Navigate to="/" replace />;
  if (isRecoveryMode) return <Navigate to="/reset-password" replace />;

  if (!superUser || !(userType === 'super_admin' || userType === 'support')) {
    return (
      <div style={{ padding: '40px', textAlign: 'center' }}>
        <h2>Access Denied</h2>
        <p>Only system administrators can access this area.</p>
        <button className="btn btn-primary" onClick={() => useAuthStore.getState().logout()} style={{ marginTop: '20px' }}>
          Logout
        </button>
      </div>
    );
  }

  return <>{children}</>;
}

function AdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const { session, userType, loading } = useAuthStore();

  if (loading) return <LoadingSpinner />;
  if (!session) return <Navigate to="/" replace />;

  if (userType !== 'super_admin') {
    return (
      <div style={{ padding: '40px', textAlign: 'center' }}>
        <h2>Access Denied</h2>
        <p>Only super admins can perform this action.</p>
        <button className="btn btn-primary" onClick={() => useAuthStore.getState().logout()} style={{ marginTop: '20px' }}>
          Logout
        </button>
      </div>
    );
  }

  return <>{children}</>;
}

/** The web address name of the company that is open. */
function useOpenSlug(): string | null {
  const { companies, activeTenantSchema, support } = useAuthStore();
  return support?.slug ?? companies.find((c) => c.schema_name === activeTenantSchema)?.slug ?? null;
}

function TenantPortal() {
  const { slug } = useParams();
  const location = useLocation();
  const open = useOpenSlug();
  const { profile, superUser, support, companies, openCompany } = useAuthStore();
  // A saved link to another of your companies opens that company
  const wanted = companies.find((c) => c.slug === slug);
  const change = !support && !superUser && wanted && slug !== open ? wanted.schema_name : null;
  useEffect(() => { if (change) openCompany(change); }, [change, openCompany]);

  // The platform team only gets in through support access
  if (superUser && !support) return <Navigate to="/admin/dashboard" replace />;
  if (change) return <LoadingSpinner />;
  if (!open) return <Navigate to="/" replace />;
  if (profile?.role === 'user') return <Navigate to="/open-till" replace />;
  if (open !== slug) return <Navigate to={`/app/${open}${location.pathname.replace(`/app/${slug}`, '') || '/dashboard'}`} replace />;
  // A new key per company, so nothing loaded for one is ever shown for another
  return <AppLayout key={open} />;
}

function LegacyAppRedirect() {
  const location = useLocation();
  const open = useOpenSlug();
  return <Navigate to={open ? `/app/${open}${location.pathname.slice(4) || '/dashboard'}` : '/'} replace />;
}

function AppCatchAll() {
  const { slug } = useParams();
  return <Navigate to={`/app/${slug}/dashboard`} replace />;
}

function LoyaltyRegisterWithSlug() {
  const { slug } = useParams();
  return <LoyaltyRegister tenantSlug={slug} />;
}

export default function AppRouter() {
  const initialize = useAuthStore((s) => s.initialize);

  useEffect(() => {
    initialize();
  }, [initialize]);

  return (
    <BrowserRouter>
      <Suspense fallback={<LoadingSpinner />}>
      <Routes>
        <Route path="/" element={desktop ? <Navigate to="/pos/access" replace /> : <Landing />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/terms" element={<Terms />} />
        <Route
          path="/tenant-select"
          element={
            <ProtectedRoute>
              <TenantSelect />
            </ProtectedRoute>
          }
        />
        <Route path="/start" element={<ProtectedRoute><Start /></ProtectedRoute>} />
        {/* Not behind ProtectedRoute: a till already open has no head office sign-in */}
        <Route path="/open-till" element={<OpenTill />} />
        <Route
          path="/help"
          element={
            <ProtectedRoute>
              <Faq />
            </ProtectedRoute>
          }
        />

        <Route
          path="/admin"
          element={
            <AdminRoute>
              <AdminLayout />
            </AdminRoute>
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<AdminDashboard />} />
          <Route path="tenants" element={<AdminTenants />} />
          <Route path="tenants/:tenantId" element={<AdminTenantDetail />} />
          <Route
            path="tenants/provision"
            element={
              <AdminOnlyRoute>
                <AdminTenantProvision />
              </AdminOnlyRoute>
            }
          />
          <Route path="super-users" element={<AdminSuperUsers />} />
          <Route path="plans" element={<AdminPlans />} />
          <Route path="health" element={<AdminHealth />} />
          <Route path="activity" element={<AdminActivity />} />
          <Route path="devices" element={<AdminDeviceCatalogue />} />
          <Route path="settings" element={<AdminSettings />} />
          <Route path="*" element={<Navigate to="/admin/dashboard" replace />} />
        </Route>

        <Route
          path="/app/:slug"
          element={
            <ProtectedRoute>
              <TenantPortal />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="sales" element={<Sales />} />
          <Route path="reporting" element={<Reporting />} />
          <Route path="cash-ups" element={<CashUps />} />
          <Route path="inventory/batches" element={<Batches />} />
          <Route path="setup/scale-labels" element={<ScaleLabels />} />
          <Route path="stores" element={<Stores />} />
          <Route path="plu" element={<Plu />} />
          <Route path="users" element={<Users />} />
          <Route path="inventory" element={<Inventory />} />
          <Route path="inventory/purchase-orders" element={<PurchaseOrders />} />
          <Route path="inventory/purchase-orders/create" element={<PurchaseOrderCreate />} />
          <Route path="setup/categories" element={<PluCategories />} />
          <Route path="setup/item-sizing" element={<ItemSizing />} />
          <Route path="setup/logbook" element={<Logbook />} />
          <Route path="setup/suppliers" element={<Suppliers />} />
          <Route path="setup/store-checklists" element={<StoreChecklists />} />
          <Route path="setup/currency-config" element={<CurrencyConfig />} />
          <Route path="setup/cashback-config" element={<CashbackConfig />} />
          <Route path="setup/devices" element={<DeviceSettings />} />
          <Route path="setup/receipt" element={<ReceiptSettings />} />
          <Route path="shelf-labels" element={<ShelfLabels />} />
          <Route path="loyalty-cards" element={<LoyaltyCards />} />
          <Route path="loyalty-notifications" element={<LoyaltyNotifications />} />
          <Route path="*" element={<AppCatchAll />} />
        </Route>

        <Route
          path="/app/*"
          element={
            <ProtectedRoute>
              <LegacyAppRedirect />
            </ProtectedRoute>
          }
        />

        {/* The installed till asks for a PIN. A browser asks for an email sign-in first. */}
        <Route path="/pos/access" element={desktop ? <PosEntry /> : <Navigate to="/open-till" replace />} />
        <Route path="/pos/select-store" element={desktop ? <PosEntry /> : <Navigate to="/open-till" replace />} />
        <Route path="/loyalty/register" element={<LoyaltyRegister />} />
        <Route path="/loyalty/:slug/register" element={<LoyaltyRegisterWithSlug />} />

        <Route
          path="/pos/:slug/:storename"
          element={<TerminalLayout />}
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<PosDashboard />} />
          <Route path="till" element={<PosTill />} />
          <Route path="transactions" element={<PosTransactions />} />
          <Route path="clock" element={<PosClock />} />
          <Route path="cash-up" element={<PosCashUp />} />
          <Route path="checklists" element={<PosChecklists />} />
          <Route path="goods-in" element={<PosGoodsIn />} />
          <Route path="devices" element={<PosDevices />} />
          <Route path="*" element={<Navigate to="dashboard" replace />} />
        </Route>

        <Route
          path="/pos"
          element={<TerminalLayout />}
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<PosDashboard />} />
          <Route path="till" element={<PosTill />} />
          <Route path="transactions" element={<PosTransactions />} />
          <Route path="clock" element={<PosClock />} />
          <Route path="cash-up" element={<PosCashUp />} />
          <Route path="checklists" element={<PosChecklists />} />
          <Route path="goods-in" element={<PosGoodsIn />} />
          <Route path="devices" element={<PosDevices />} />
          <Route path="*" element={<Navigate to="dashboard" replace />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
