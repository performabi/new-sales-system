// src/components/Layout/AppLayout.tsx
import { Suspense, useEffect } from 'react';
import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import { useAuthStore } from '../../store/authStore';
import { useAppStore } from '../../store/appStore';
import { SupportBanner, TrialBanner } from './Banners';
import ToastContainer from '../UI/ToastContainer';
import './AppLayout.css';

export default function AppLayout() {
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const applyDueScheduledChanges = useAppStore((s) => s.applyDueScheduledChanges);

  useEffect(() => {
    document.title = 'Head Office';
    if (useAuthStore.getState().support?.read_only) return;
    applyDueScheduledChanges();
    const interval = setInterval(applyDueScheduledChanges, 60_000);
    return () => clearInterval(interval);
  }, [applyDueScheduledChanges]);

  return (
    <div className={`app-layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <Sidebar />
      <main className="main-content">
        <SupportBanner />
        <TrialBanner />
        <Suspense fallback={<div className="loading-spinner"><div className="spinner" /></div>}><Outlet /></Suspense>
      </main>
      <ToastContainer />
    </div>
  );
}
