import React, { useEffect, Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import Dashboard from './components/Dashboard';
import Login from './components/Login';

// Carga perezosa (Lazy loading) de módulos para máxima optimización de memoria
const AddStaff = lazy(() => import('./components/AddStaff'));
const ManageStaff = lazy(() => import('./components/ManageStaff'));
const Attendance = lazy(() => import('./components/Attendance'));
const UsersManager = lazy(() => import('./components/UsersManager'));
const AssignmentControl = lazy(() => import('./components/AssignmentControl'));
const HistoricalAssignment = lazy(() => import('./components/HistoricalAssignment'));
const RouteDispatch = lazy(() => import('./components/RouteDispatch'));
const AddFleet = lazy(() => import('./components/AddFleet'));
const ManageFleet = lazy(() => import('./components/ManageFleet'));
const FleetDashboard = lazy(() => import('./components/FleetDashboard'));
const WashCertification = lazy(() => import('./components/WashCertification'));
const DailyPlanning = lazy(() => import('./components/DailyPlanning'));
const RuteoView = lazy(() => import('./components/RuteoView'));
const Briefing = lazy(() => import('./components/Briefing'));
const ChangeHistory = lazy(() => import('./components/ChangeHistory'));
const ManualDeUso = lazy(() => import('./components/ManualDeUso'));
const EstatusDiario = lazy(() => import('./components/EstatusDiario'));
const Indicadores = lazy(() => import('./components/Indicadores'));
const PortalConductoresMobile = lazy(() => import('./components/PortalConductoresMobile'));
const MantenedorRutas = lazy(() => import('./components/MantenedorRutas'));

import { usePlanningStore } from './store/planningStore';
import { useFleetStore } from './store/fleetStore';
import { useStaffStore } from './store/staffStore';
import { useRouteRangesStore } from './store/routeRangesStore';
import { supabase } from './lib/supabase';

const PageLoader = () => (
  <div className="flex flex-col items-center justify-center min-h-[45vh] text-slate-400 gap-2.5 animate-in fade-in duration-200">
    <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
    <span className="text-xs font-semibold text-slate-500">Cargando módulo...</span>
  </div>
);

function App() {
  const { initPlanningFromDb } = usePlanningStore();

  useEffect(() => {
    // Aislar completamente el portal mobile (/mis-rutas): no ejecutar cargas globales ni Realtime de escritorio
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/mis-rutas')) {
      return;
    }

    // 0. Liberación de memoria local (eliminar cachés antiguas no utilizadas)
    try {
      localStorage.removeItem('keylogistics_pago_dotacion');
      localStorage.removeItem('keylogistics_pago_dotacion_transmitted');
      localStorage.removeItem('keylogistics_pago_dotacion_contracts');
      localStorage.removeItem('keylogistics_pago_dotacion_history');
    } catch (e) {}

    // 1. Carga inicial garantizada de datos desde Supabase
    initPlanningFromDb?.();
    useFleetStore.getState().fetchFleet?.();
    useStaffStore.getState().fetchStaff?.();
    useRouteRangesStore.getState().fetchRouteRanges?.();

    // 2. Auto-detección de nueva versión desplegada en producción (recarga automática sin requerir Ctrl+F5)
    const checkAppVersionUpdate = async () => {
      try {
        if (typeof document === 'undefined' || document.hidden) return;
        const currentScript = document.querySelector('script[type="module"][src*="/assets/index-"]');
        const currentSrc = currentScript?.getAttribute('src');
        if (!currentSrc) return; // En modo dev local no aplica
        const res = await fetch(`/index.html?_v=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const html = await res.text();
        const match = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/);
        if (match && match[0] && match[0] !== currentSrc) {
          console.log('[VersionSync] Nueva versión detectada en producción, recargando aplicación...', match[0]);
          window.location.reload();
        }
      } catch (e) {}
    };

    const versionInterval = setInterval(checkAppVersionUpdate, 45000);
    window.addEventListener('focus', checkAppVersionUpdate);

    // 3. Intervalo periódico de respaldo en segundo plano (5 min; Realtime ya sincroniza al instante)
    const refreshInterval = setInterval(() => {
      // Optimización: si la pestaña está en segundo plano u oculta, pausar para no gastar red ni CPU
      if (typeof document !== 'undefined' && document.hidden) return;
      useFleetStore.getState().fetchFleet?.();
      useStaffStore.getState().fetchStaff?.();
    }, 300000); // Cada 5 minutos

    // 3. Suscripciones Realtime a Supabase: sincroniza automáticamente entre notebooks
    let debounceTimer = null;
    let fleetTimer = null;
    let staffTimer = null;
    try {
      const channelPlanning = supabase
        .channel('realtime:planning_assignments')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'planning_assignments' }, (payload) => {
          const changedFecha = payload?.new?.fecha || payload?.old?.fecha;
          if (changedFecha === '__fleet_extended_meta__') {
            if (fleetTimer) clearTimeout(fleetTimer);
            fleetTimer = setTimeout(() => {
              useFleetStore.getState().fetchFleet?.();
            }, 600);
            return;
          }
          if (changedFecha === '__staff_dates_meta__') {
            if (staffTimer) clearTimeout(staffTimer);
            staffTimer = setTimeout(() => {
              useStaffStore.getState().fetchStaff?.();
            }, 600);
            return;
          }
          if (changedFecha === '__route_ranges_config__') {
            useRouteRangesStore.getState().fetchRouteRanges?.();
            return;
          }
          // Claves gestionadas por otros módulos/canales o bajo demanda: evitar recargar todo planning
          if (
            changedFecha === '__estatus_diario__' ||
            changedFecha === '__user_permissions__' ||
            changedFecha === '__saved_history__' ||
            changedFecha === '__change_history__' ||
            (typeof changedFecha === 'string' && changedFecha.startsWith('__pago_'))
          ) {
            return;
          }
          console.log('[Realtime] Notificación de actualización en planning_assignments:', changedFecha || payload);
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            const status = usePlanningStore.getState().cloudSyncStatus;
            if (status !== 'syncing') {
              initPlanningFromDb?.();
            }
          }, 3500);
        })
        .subscribe();

      const channelFleet = supabase
        .channel('realtime:fleet')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'fleet' }, () => {
          if (fleetTimer) clearTimeout(fleetTimer);
          fleetTimer = setTimeout(() => {
            useFleetStore.getState().fetchFleet?.();
          }, 600);
        })
        .subscribe();

      const channelStaff = supabase
        .channel('realtime:staff')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'staff' }, () => {
          if (staffTimer) clearTimeout(staffTimer);
          staffTimer = setTimeout(() => {
            useStaffStore.getState().fetchStaff?.();
          }, 600);
        })
        .subscribe();

      const channelWashes = supabase
        .channel('realtime:registro_servicios_flota_global')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'registro_servicios_flota' }, () => {
          if (fleetTimer) clearTimeout(fleetTimer);
          fleetTimer = setTimeout(() => {
            useFleetStore.getState().fetchFleet?.();
          }, 600);
        })
        .subscribe();

      return () => {
        clearInterval(refreshInterval);
        clearInterval(versionInterval);
        window.removeEventListener('focus', checkAppVersionUpdate);
        if (debounceTimer) clearTimeout(debounceTimer);
        if (fleetTimer) clearTimeout(fleetTimer);
        if (staffTimer) clearTimeout(staffTimer);
        try {
          supabase.removeChannel(channelPlanning);
          supabase.removeChannel(channelFleet);
          supabase.removeChannel(channelStaff);
          supabase.removeChannel(channelWashes);
        } catch (e) {}
      };
    } catch (err) {
      console.warn('[Realtime] Error iniciando suscripción:', err);
      return () => {
        clearInterval(refreshInterval);
        clearInterval(versionInterval);
        window.removeEventListener('focus', checkAppVersionUpdate);
      };
    }
  }, [initPlanningFromDb]);

  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/mis-rutas" element={<PortalConductoresMobile />} />
          <Route path="/" element={<Layout />}>
            <Route index element={<Dashboard />} />
            <Route path="assignment" element={<Login><AssignmentControl /></Login>} />
            <Route path="historical-assignment" element={<Login><HistoricalAssignment /></Login>} />
            <Route path="route-dispatch" element={<Login><RouteDispatch /></Login>} />
            <Route path="route-dispatch-external" element={<Login><RouteDispatch onlyExternal={true} /></Login>} />
            <Route path="route-maintainer" element={<Login><MantenedorRutas /></Login>} />
            <Route path="fleet-dashboard" element={<Login><FleetDashboard /></Login>} />
            <Route path="fleet-spid" element={<Login><FleetDashboard isSpidOnly={true} /></Login>} />
            <Route path="wash-certification" element={<Login><WashCertification /></Login>} />
            <Route path="fleet" element={<Login><AddFleet /></Login>} />
            <Route path="manage-fleet" element={<Login><ManageFleet /></Login>} />
            <Route path="daily-planning" element={<Login><DailyPlanning /></Login>} />
            <Route path="ruteo" element={<Login><RuteoView /></Login>} />
            <Route path="estatus-diario" element={<Login><EstatusDiario /></Login>} />
            <Route path="indicadores" element={<Login><Indicadores /></Login>} />
            <Route path="change-history" element={<Login><ChangeHistory /></Login>} />
            <Route path="briefing" element={<Login><Briefing /></Login>} />
            <Route path="manual-de-uso" element={<Login><ManualDeUso /></Login>} />
            <Route path="planning" element={<Navigate to="/daily-planning" replace />} />
            <Route path="add-staff" element={<Login><AddStaff /></Login>} />
            <Route path="manage-staff" element={<Login><ManageStaff /></Login>} />
            <Route path="attendance" element={<Login><Attendance /></Login>} />
            <Route path="users" element={<Login><UsersManager /></Login>} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
