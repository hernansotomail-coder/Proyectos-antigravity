import React, { useState, useEffect } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { 
  Users, UserCog, CalendarClock, LayoutDashboard, Menu, X, 
  LogOut, ChevronDown, ChevronRight, ChevronLeft, Truck, Key, Layers, 
  FileText, FileSpreadsheet, History, Shield, ShieldCheck, Wrench, Send, BookOpen,
  BarChart3, Zap, Activity
} from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { useAuthStore, canUserViewMenu } from '../store/authStore';

export default function Layout() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false); // Barra retráctil (Requisito 4)

  const [isPlanificacionOpen, setIsPlanificacionOpen] = useState(true);
  const [isTransporteOpen, setIsTransporteOpen] = useState(true);
  const [isAdminFlotaOpen, setIsAdminFlotaOpen] = useState(true);
  const [isAdminDotacionOpen, setIsAdminDotacionOpen] = useState(true);

  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, logout, user } = useAuthStore();

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  // Monitoreo de inactividad de 10 minutos para usuarios con bloqueo asignado
  useEffect(() => {
    const isAutoLockEnabled = isAuthenticated && (user?.auto_lock_10min === true || user?.permissions?.auto_lock_10min === true);
    if (!isAutoLockEnabled) return;

    const INACTIVITY_LIMIT_MS = 10 * 60 * 1000; // 10 minutos (600.000 ms)
    let lastActivity = Date.now();
    let lastThrottledRecord = 0;

    const handleUserActivity = () => {
      const now = Date.now();
      // Throttling: registrar actividad como máximo cada 4 segundos para no consumir CPU
      if (now - lastThrottledRecord > 4000) {
        lastActivity = now;
        lastThrottledRecord = now;
      }
    };

    const activityEvents = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];
    activityEvents.forEach(evt => {
      window.addEventListener(evt, handleUserActivity, { passive: true });
    });

    const checkInterval = setInterval(() => {
      const idleTime = Date.now() - lastActivity;
      if (idleTime >= INACTIVITY_LIMIT_MS) {
        const usernameToLock = user?.username || '';
        if (usernameToLock) {
          sessionStorage.setItem('keylogistics_locked_username', usernameToLock);
        }
        logout();
        toast.warning('Sesión bloqueada por inactividad (10 minutos sin interacción). Ingresa tu contraseña para continuar.');
      }
    }, 10000); // Evaluar cada 10 segundos

    return () => {
      clearInterval(checkInterval);
      activityEvents.forEach(evt => {
        window.removeEventListener(evt, handleUserActivity);
      });
    };
  }, [isAuthenticated, user, logout]);

  // 1. Menú Planificación
  const allPlanificacionItems = [
    { key: 'daily-planning', name: 'Asignación diaria', path: '/daily-planning', icon: Layers },
    { key: 'ruteo', name: 'Ruteo', path: '/ruteo', icon: FileSpreadsheet },
    { key: 'change-history', name: 'Histórico de cambios', path: '/change-history', icon: History },
    { key: 'briefing', name: 'Briefing', path: '/briefing', icon: FileText },
    { key: 'route-dispatch-external', name: 'Envío de rutas externos', path: '/route-dispatch-external', icon: Send },
    { key: 'route-maintainer', name: 'Mantenedor de rutas', path: '/route-maintainer', icon: Wrench },
  ];

  // 2. Menú Transporte (Operacional)
  const allTransporteItems = [
    { key: 'assignment', name: 'Disponibilización', path: '/assignment', icon: Truck },
    { key: 'historical-assignment', name: 'Histórico disponibilización', path: '/historical-assignment', icon: History },
    { key: 'route-dispatch', name: 'Envío de rutas', path: '/route-dispatch', icon: Send },
    { key: 'estatus-diario', name: 'Estatus diario', path: '/estatus-diario', icon: BarChart3 },
  ];

  // 3. Menú Gestión de Flota
  const allAdminFlotaItems = [
    { key: 'fleet-dashboard', name: 'Dashboard Flota', path: '/fleet-dashboard', icon: LayoutDashboard },
    { key: 'fleet-spid', name: 'Flota SPID', path: '/fleet-spid', icon: Zap },
    { key: 'wash-certification', name: 'Certificación de lavados', path: '/wash-certification', icon: ShieldCheck },
    { key: 'fleet', name: 'Agregar Flota', path: '/fleet', icon: Truck },
    { key: 'manage-fleet', name: 'Gestión Flota', path: '/manage-fleet', icon: UserCog },
  ];

  // 4. Menú Administración dotación
  const allAdminDotacionItems = [
    { key: 'dashboard', name: 'Dashboard', path: '/', icon: LayoutDashboard },
    { key: 'add-staff', name: 'Agregar Dotación', path: '/add-staff', icon: Users },
    { key: 'manage-staff', name: 'Gestión Dotación', path: '/manage-staff', icon: UserCog },
    { key: 'attendance', name: 'Asistencia', path: '/attendance', icon: CalendarClock },
    { key: 'users', name: 'Usuarios', path: '/users', icon: Key },
  ];

  // Filtrar según permisos de usuario configurables (Requisito 4)
  const planificacionItems = allPlanificacionItems.filter(i => canUserViewMenu(user, i.key));
  const transporteItems = allTransporteItems.filter(i => canUserViewMenu(user, i.key));
  const adminFlotaItems = allAdminFlotaItems.filter(i => canUserViewMenu(user, i.key));
  const adminDotacionItems = allAdminDotacionItems.filter(i => canUserViewMenu(user, i.key));

  const isAnyPlanificacionActive = planificacionItems.some(
    item => location.pathname === item.path || location.pathname === '/planning'
  );
  const isAnyTransporteActive = transporteItems.some(item => location.pathname === item.path);
  const isAnyAdminFlotaActive = adminFlotaItems.some(item => location.pathname === item.path);
  const isAnyAdminDotacionActive = adminDotacionItems.some(item => location.pathname === item.path);

  return (
    <div className="flex h-screen bg-slate-50 text-slate-900 overflow-hidden">
      
      {/* Sidebar Desktop Retráctil (Requisito 4) */}
      <aside 
        className={`hidden md:flex flex-col bg-white border-r border-slate-200 shadow-sm z-20 transition-all duration-300 ease-in-out shrink-0 ${
          isSidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        {/* Header del Sidebar */}
        <div className={`border-b border-slate-100 flex items-center transition-all ${
          isSidebarCollapsed ? 'p-3 flex-col gap-2 justify-center' : 'p-4 justify-between'
        }`}>
          {!isSidebarCollapsed ? (
            <>
              <div className="flex flex-col items-center justify-center flex-1">
                <div className="bg-white rounded-lg shadow-2xs border border-slate-200 px-2 py-1 flex items-center justify-center">
                  <img 
                    src="/keycore-logo.png" 
                    alt="Keycore distribución Logo" 
                    className="h-9 w-auto object-contain shrink-0"
                  />
                </div>
                <p className="text-[10px] text-slate-500 font-black tracking-widest uppercase mt-1 text-center">Keycore distribución</p>
              </div>
              <button 
                onClick={() => setIsSidebarCollapsed(true)}
                className="p-1.5 hover:bg-slate-100 rounded-xl text-slate-400 hover:text-slate-700 transition-colors ml-2"
                title="Contraer menú"
              >
                <ChevronLeft size={18} />
              </button>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 w-full">
              <div 
                onClick={() => setIsSidebarCollapsed(false)}
                className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center p-1 shadow-2xs cursor-pointer hover:scale-105 transition-transform"
                title="Keycore distribución - Clic para expandir menú"
              >
                <img 
                  src="/keycore-logo.png" 
                  alt="Keycore distribución" 
                  className="w-full h-full object-contain"
                />
              </div>
              <button 
                onClick={() => setIsSidebarCollapsed(false)}
                className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-blue-600 transition-colors"
                title="Expandir menú"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>

        {/* Navegación Desktop */}
        <nav className="flex-1 px-3 space-y-2 mt-3 overflow-y-auto overflow-x-hidden">
          
          {/* VISTA EXPANDIDA */}
          {!isSidebarCollapsed ? (
            <>
              {/* 0. Módulo Indicadores (arriba de Planificación) */}
              {canUserViewMenu(user, 'indicadores') && (
                <div className="pb-1">
                  <NavLink
                    to="/indicadores"
                    className={({ isActive }) =>
                      `w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl transition-all text-xs font-bold ${
                        isActive
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200/70'
                      }`
                    }
                  >
                    <Activity size={18} className="shrink-0" />
                    <span>Indicadores</span>
                  </NavLink>
                </div>
              )}

              {/* 1. Menú Planificación */}
              {planificacionItems.length > 0 && (
                <div className="pt-1">
                  <button
                    onClick={() => setIsPlanificacionOpen(!isPlanificacionOpen)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all ${
                      isAnyPlanificacionActive && !isPlanificacionOpen
                        ? 'bg-blue-50/70 text-blue-700 font-bold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <CalendarClock size={18} className="text-blue-600 shrink-0" />
                      <span className="text-xs font-bold">Planificación</span>
                    </div>
                    {isPlanificacionOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  
                  {isPlanificacionOpen && (
                    <div className="mt-1 ml-3 pl-3 border-l-2 border-slate-100 space-y-1">
                      {planificacionItems.map((item) => (
                        <NavLink
                          key={item.path}
                          to={item.path}
                          className={({ isActive }) =>
                            `flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all text-xs font-semibold ${
                              isActive
                                ? 'bg-blue-50 text-blue-700 shadow-xs'
                                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                            }`
                          }
                        >
                          <item.icon size={16} />
                          <span>{item.name}</span>
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 2. Menú Transporte */}
              {transporteItems.length > 0 && (
                <div className="pt-1">
                  <button
                    onClick={() => setIsTransporteOpen(!isTransporteOpen)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all ${
                      isAnyTransporteActive && !isTransporteOpen
                        ? 'bg-blue-50/70 text-blue-700 font-bold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Truck size={18} className="text-emerald-600 shrink-0" />
                      <span className="text-xs font-bold">Transporte</span>
                    </div>
                    {isTransporteOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  
                  {isTransporteOpen && (
                    <div className="mt-1 ml-3 pl-3 border-l-2 border-slate-100 space-y-1">
                      {transporteItems.map((item) => (
                        <NavLink
                          key={item.path}
                          to={item.path}
                          className={({ isActive }) =>
                            `flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all text-xs font-semibold ${
                              isActive
                                ? 'bg-blue-50 text-blue-700 shadow-xs'
                                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                            }`
                          }
                        >
                          <item.icon size={16} />
                          <span>{item.name}</span>
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 3. Menú Gestión de Flota */}
              <div className="pt-1">
                <button
                  onClick={() => setIsAdminFlotaOpen(!isAdminFlotaOpen)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all ${
                    isAnyAdminFlotaActive && !isAdminFlotaOpen
                      ? 'bg-blue-50/70 text-blue-700 font-bold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Shield size={18} className="text-indigo-600 shrink-0" />
                    <span className="text-xs font-bold">Gestión de Flota</span>
                  </div>
                  {isAdminFlotaOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                
                {isAdminFlotaOpen && (
                  <div className="mt-1 ml-3 pl-3 border-l-2 border-slate-100 space-y-1">
                    {adminFlotaItems.map((item) => (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        className={({ isActive }) =>
                          `flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all text-xs font-semibold ${
                            isActive
                              ? 'bg-blue-50 text-blue-700 shadow-xs'
                              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                          }`
                        }
                      >
                        <item.icon size={16} />
                        <span>{item.name}</span>
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>

              {/* 4. Menú Gestión de Dotación */}
              <div className="pt-1">
                <button
                  onClick={() => setIsAdminDotacionOpen(!isAdminDotacionOpen)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all ${
                    isAnyAdminDotacionActive && !isAdminDotacionOpen
                      ? 'bg-blue-50/70 text-blue-700 font-bold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Users size={18} className="text-amber-600 shrink-0" />
                    <span className="text-xs font-bold">Gestión de Dotación</span>
                  </div>
                  {isAdminDotacionOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                
                {isAdminDotacionOpen && (
                  <div className="mt-1 ml-3 pl-3 border-l-2 border-slate-100 space-y-1">
                    {adminDotacionItems.map((item) => (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        className={({ isActive }) =>
                          `flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all text-xs font-semibold ${
                            isActive
                              ? 'bg-blue-50 text-blue-700 shadow-xs'
                              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                          }`
                        }
                      >
                        <item.icon size={16} />
                        <span>{item.name}</span>
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>

              {/* 5. Menú Aparte Independiente: Manual de uso (Requisito: menú aparte, no sub-menú) */}
              <div className="pt-2 mt-2 border-t border-slate-200/80">
                <div className="px-3 mb-1.5 text-[10px] font-black text-slate-400 uppercase tracking-wider">
                  Documentación
                </div>
                <NavLink
                  to="/manual-de-uso"
                  className={({ isActive }) =>
                    `w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all ${
                      isActive
                        ? 'bg-blue-600 text-white font-bold shadow-sm'
                        : 'text-slate-700 bg-slate-50/90 hover:bg-blue-50 hover:text-blue-700 font-semibold border border-slate-200/70 shadow-2xs'
                    }`
                  }
                >
                  <div className="flex items-center gap-2.5">
                    <BookOpen size={18} className="text-amber-500 shrink-0" />
                    <span className="text-xs font-bold">Manual de uso</span>
                  </div>
                  <span className="text-[10px] bg-amber-400/20 text-amber-800 font-black px-1.5 py-0.5 rounded-md uppercase tracking-wide">
                    OFICIAL
                  </span>
                </NavLink>
              </div>
            </>
          ) : (
            /* VISTA RETRÁCTIL / COLAPSADA (Íconos centrados con Tooltip) */
            <div className="flex flex-col items-center gap-3 pt-2">
              {canUserViewMenu(user, 'indicadores') && (
                <div className="flex flex-col items-center gap-1.5 w-full pb-2 border-b border-slate-100">
                  <span className="text-[8px] font-black text-slate-300 uppercase">KPI</span>
                  <NavLink
                    to="/indicadores"
                    title="Indicadores"
                    className={({ isActive }) =>
                      `w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                        isActive
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'text-slate-500 hover:bg-slate-100 hover:text-blue-600'
                      }`
                    }
                  >
                    <Activity size={18} />
                  </NavLink>
                </div>
              )}

              {/* Planificación colapsado */}
              {user?.role !== 'Visualizador' && (
                <div className="flex flex-col items-center gap-1.5 w-full pb-2 border-b border-slate-100">
                  <span className="text-[8px] font-black text-slate-300 uppercase">Plan</span>
                  {planificacionItems.map(item => {
                    const isActive = location.pathname === item.path;
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        title={item.name}
                        className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                          isActive 
                            ? 'bg-blue-600 text-white shadow-sm' 
                            : 'text-slate-500 hover:bg-slate-100 hover:text-blue-600'
                        }`}
                      >
                        <item.icon size={18} />
                      </NavLink>
                    );
                  })}
                </div>
              )}

              {/* Transporte colapsado */}
              {user?.role !== 'Visualizador' && (
                <div className="flex flex-col items-center gap-1.5 w-full pb-2 border-b border-slate-100">
                  <span className="text-[8px] font-black text-slate-300 uppercase">Transp</span>
                  {transporteItems.map(item => {
                    const isActive = location.pathname === item.path;
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        title={item.name}
                        className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                          isActive 
                            ? 'bg-emerald-600 text-white shadow-sm' 
                            : 'text-slate-500 hover:bg-slate-100 hover:text-emerald-600'
                        }`}
                      >
                        <item.icon size={18} />
                      </NavLink>
                    );
                  })}
                </div>
              )}

              {/* Administración Flota colapsado */}
              <div className="flex flex-col items-center gap-1.5 w-full pb-2 border-b border-slate-100">
                <span className="text-[8px] font-black text-slate-300 uppercase">Flota</span>
                {adminFlotaItems.map(item => {
                  const isActive = location.pathname === item.path;
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      title={item.name}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                        isActive 
                          ? 'bg-indigo-600 text-white shadow-sm' 
                          : 'text-slate-500 hover:bg-slate-100 hover:text-indigo-600'
                      }`}
                    >
                      <item.icon size={18} />
                    </NavLink>
                  );
                })}
              </div>

              {/* Administración Dotación colapsado */}
              <div className="flex flex-col items-center gap-1.5 w-full pb-2">
                <span className="text-[8px] font-black text-slate-300 uppercase">Dotac</span>
                {adminDotacionItems.map(item => {
                  const isActive = location.pathname === item.path;
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      title={item.name}
                      className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                        isActive 
                          ? 'bg-amber-600 text-white shadow-sm' 
                          : 'text-slate-500 hover:bg-slate-100 hover:text-amber-600'
                      }`}
                    >
                      <item.icon size={18} />
                    </NavLink>
                  );
                })}
              </div>

              {/* Manual de uso colapsado */}
              <div className="pt-2 border-t border-slate-200/80 w-full flex flex-col items-center gap-1.5">
                <span className="text-[8px] font-black text-slate-300 uppercase">Guía</span>
                <NavLink
                  to="/manual-de-uso"
                  title="Manual de uso"
                  className={({ isActive }) =>
                    `w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
                      isActive 
                        ? 'bg-blue-600 text-white shadow-sm' 
                        : 'text-slate-600 bg-slate-50 hover:bg-blue-50 hover:text-blue-600 border border-slate-200/60'
                    }`
                  }
                >
                  <BookOpen size={18} className="text-amber-500" />
                </NavLink>
              </div>

            </div>
          )}

        </nav>

        {/* Footer Sidebar (Cerrar Sesión) - Siempre visible y fijo en la parte inferior */}
        <div className="p-3 border-t border-slate-200 bg-white shrink-0 mt-auto z-10 shadow-xs">
          {!isSidebarCollapsed ? (
            <button
              onClick={handleLogout}
              className="flex w-full items-center gap-2.5 px-3 py-2.5 rounded-xl text-slate-600 hover:bg-red-50 hover:text-red-600 transition-all text-xs font-bold cursor-pointer"
              title="Cerrar Sesión"
            >
              <LogOut size={16} className="text-red-500 shrink-0" />
              <span>Cerrar Sesión</span>
            </button>
          ) : (
            <button
              onClick={handleLogout}
              title="Cerrar Sesión"
              className="w-10 h-10 mx-auto rounded-xl flex items-center justify-center text-slate-500 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
            >
              <LogOut size={18} className="text-red-500" />
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        
        {/* Mobile Header con botón permanente Cerrar Sesión */}
        <header className="md:hidden flex items-center justify-between p-3.5 bg-white border-b border-slate-200 z-10 shrink-0 shadow-2xs">
          <div className="flex flex-col items-start">
            <div className="bg-white rounded-md border border-slate-200 px-1.5 py-0.5 flex items-center justify-center">
              <img 
                src="/keycore-logo.png" 
                alt="Keycore distribución Logo" 
                className="h-7 w-auto object-contain"
              />
            </div>
            <p className="text-[9px] text-slate-500 font-black uppercase tracking-wider mt-0.5">Keycore distribución</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
              title="Cerrar Sesión"
            >
              <LogOut size={14} className="text-red-500" />
              <span>Cerrar Sesión</span>
            </button>
            <button 
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} 
              className="p-2 text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
              aria-label="Abrir menú"
            >
              {isMobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </header>

        {/* Mobile Menu Dropdown */}
        {isMobileMenuOpen && (
          <nav className="md:hidden bg-white border-b border-slate-200 px-4 py-3 space-y-2 z-30 absolute w-full top-16 shadow-xl max-h-[calc(100vh-4rem)] overflow-y-auto">
            {canUserViewMenu(user, 'indicadores') && (
              <NavLink
                to="/indicadores"
                onClick={() => setIsMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 px-3 py-2.5 rounded-xl transition-all text-xs font-bold ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200/70'
                  }`
                }
              >
                <Activity size={16} />
                <span>Indicadores</span>
              </NavLink>
            )}

            {user?.role !== 'Visualizador' && (
              <>
                <div className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 pt-1">
                  Planificación
                </div>
                {planificacionItems.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold ${
                        isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
                      }`
                    }
                  >
                    <item.icon size={16} />
                    <span>{item.name}</span>
                  </NavLink>
                ))}

                <div className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 pt-2">
                  Transporte
                </div>
                {transporteItems.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold ${
                        isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
                      }`
                    }
                  >
                    <item.icon size={16} />
                    <span>{item.name}</span>
                  </NavLink>
                ))}
              </>
            )}

            <div className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 pt-2">
              Gestión de Flota
            </div>
            {adminFlotaItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setIsMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold ${
                    isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
                  }`
                }
              >
                <item.icon size={16} />
                <span>{item.name}</span>
              </NavLink>
            ))}

            <div className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 pt-2">
              Gestión de Dotación
            </div>
            {adminDotacionItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setIsMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold ${
                    isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
                  }`
                }
              >
                <item.icon size={16} />
                <span>{item.name}</span>
              </NavLink>
            ))}

            {/* Manual de uso en Mobile */}
            <div className="pt-2 mt-2 border-t border-slate-200">
              <NavLink
                to="/manual-de-uso"
                onClick={() => setIsMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold ${
                    isActive ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-700 border border-slate-200'
                  }`
                }
              >
                <div className="flex items-center gap-2.5">
                  <BookOpen size={16} className="text-amber-500" />
                  <span>Manual de uso</span>
                </div>
                <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-black">
                  OFICIAL
                </span>
              </NavLink>
            </div>

            {isAuthenticated && (
              <button
                onClick={() => {
                  handleLogout();
                  setIsMobileMenuOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-3 py-2.5 mt-3 border-t border-slate-100 text-slate-600 hover:bg-red-50 hover:text-red-600 text-xs font-semibold"
              >
                <LogOut size={16} />
                <span>Cerrar Sesión</span>
              </button>
            )}
          </nav>
        )}

        {/* Page Content */}
        <div className="flex-1 overflow-auto bg-slate-50 flex flex-col min-h-0">
          <Outlet />
        </div>
      </main>

      <Toaster position="bottom-right" richColors />
    </div>
  );
}
