import React, { useState, useMemo } from 'react';
import { Calendar, LogOut, RefreshCw, Truck, User, AlertCircle, X } from 'lucide-react';
import { supabase } from '../lib/supabase';

const CACHE_PREFIX = 'kl_portal_mobile_v4_';

const ESTADOS_JUSTIFICADOS_SIN_RUTAS = new Set([
  'licencia',
  'licencia medica',
  'vacaciones',
  'permiso con goce',
  'permiso sin goce'
]);

function normalizarRut(raw) {
  return String(raw || '').replace(/[^0-9kK]/g, '').toUpperCase();
}

function formatearRut(raw) {
  const clean = normalizarRut(raw);
  if (clean.length < 2) return clean;
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  return `${body}-${dv}`;
}

function generarVariantesRut(raw) {
  const clean = normalizarRut(raw);
  if (clean.length < 2) return [String(raw || '').trim()].filter(Boolean);
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  const formatted = `${body.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${dv}`;
  const plainDash = `${body}-${dv}`;
  return Array.from(new Set([
    formatted,
    formatted.toLowerCase(),
    plainDash,
    plainDash.toLowerCase(),
    clean,
    clean.toLowerCase(),
    String(raw || '').trim()
  ])).filter(Boolean);
}

function normalizarTexto(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function coincideTrabajador(campoRuta, nombreTrabajador) {
  const target = normalizarTexto(nombreTrabajador);
  const raw = normalizarTexto(campoRuta);
  if (!target || !raw) return false;
  if (raw === target) return true;
  return raw.split(/[\/+,]/).some(part => part.trim() === target);
}

function coincideEnRuta(row, rutClean, nombreTrabajador) {
  if (!row) return false;
  if (rutClean) {
    const rutsEnRuta = [row.conductor_rut, row.aux1_rut, row.aux2_rut]
      .map(normalizarRut)
      .filter(Boolean);
    if (rutsEnRuta.includes(rutClean)) return true;
  }
  const camposNombre = [row.conductor_name, row.aux1_name, row.aux2_name, row.conductor, row.auxiliar];
  return camposNombre.some(campo => coincideTrabajador(campo, nombreTrabajador));
}

function getChileTodayParts() {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const year = Number(parts.find(p => p.type === 'year')?.value);
    const month = Number(parts.find(p => p.type === 'month')?.value);
    const day = Number(parts.find(p => p.type === 'day')?.value);
    if (year && month && day) return { year, month, day };
  } catch (e) {}
  const d = new Date(Date.now() - 3 * 3600 * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIso(dateUtc) {
  return `${dateUtc.getUTCFullYear()}-${pad2(dateUtc.getUTCMonth() + 1)}-${pad2(dateUtc.getUTCDate())}`;
}

function toDmy(dateUtc) {
  return `${pad2(dateUtc.getUTCDate())}-${pad2(dateUtc.getUTCMonth() + 1)}-${dateUtc.getUTCFullYear()}`;
}

function getDiaSemanaDmy(dmy) {
  const [d, m, y] = String(dmy).split('-').map(Number);
  if (!d || !m || !y) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  return DIAS_SEMANA[dt.getUTCDay()] || '';
}

function parseDmyTs(dmy) {
  const [d, m, y] = String(dmy).split('-').map(Number);
  if (!d || !m || !y) return 0;
  return Date.UTC(y, m - 1, d);
}

// Calcula el periodo actual (21 al 20) en hora de Chile hasta el día de hoy
function getPeriodoActual() {
  const { year, month, day } = getChileTodayParts();
  let startYear = year;
  let startMonth = month;
  let endYear = year;
  let endMonth = month;

  if (day >= 21) {
    // Ej: 25 Nov -> 21 Nov a 20 Dic
    if (month === 12) {
      endYear = year + 1;
      endMonth = 1;
    } else {
      endMonth = month + 1;
    }
  } else {
    // Ej: 3 Dic -> 21 Nov a 20 Dic
    if (month === 1) {
      startYear = year - 1;
      startMonth = 12;
    } else {
      startMonth = month - 1;
    }
  }

  const startDate = new Date(Date.UTC(startYear, startMonth - 1, 21));
  const endDate = new Date(Date.UTC(endYear, endMonth - 1, 20));
  const todayDate = new Date(Date.UTC(year, month - 1, day));
  const effectiveEnd = todayDate < endDate ? todayDate : endDate;

  const datesDmy = [];
  const datesInfo = [];
  const cursor = new Date(startDate.getTime());
  while (cursor <= effectiveEnd) {
    const dmy = toDmy(cursor);
    const iso = toIso(cursor);
    const isSunday = cursor.getUTCDay() === 0;
    datesDmy.push(dmy);
    datesInfo.push({ dmy, iso, isSunday });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const diasSinDomingos = datesInfo.filter(d => !d.isSunday).length;
  const label = `21 ${MESES_CORTOS[startMonth - 1]} – 20 ${MESES_CORTOS[endMonth - 1]}`;
  return {
    key: `${toIso(startDate)}_${toIso(endDate)}`,
    label,
    startIso: toIso(startDate),
    endIso: toIso(endDate),
    todayIso: toIso(effectiveEnd),
    datesDmy,
    datesInfo,
    diasTranscurridos: datesDmy.length,
    diasSinDomingos
  };
}

function calcularViajes(rutas) {
  const uniqueTrips = new Set();
  rutas.forEach(r => {
    const v = r.n_vuelta !== undefined && r.n_vuelta !== null && String(r.n_vuelta).trim() !== ''
      ? String(r.n_vuelta).trim()
      : `SIN_VUELTA_${r.ruta}`;
    uniqueTrips.add(`${r.fecha}__${v}`);
  });
  return uniqueTrips.size;
}

function limpiarCamionSinPatente(camion) {
  const limpio = String(camion || '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim();
  return limpio || '—';
}

function consolidarPorVuelta(items) {
  const groupsMap = new Map();

  items.forEach(r => {
    const rawVuelta = r.n_vuelta !== undefined && r.n_vuelta !== null ? String(r.n_vuelta).trim() : '';
    const key = rawVuelta !== '' ? rawVuelta : '__SIN_VUELTA__';

    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        n_vuelta: rawVuelta,
        rutas: [],
        conductores: new Set(),
        auxiliares: new Set(),
        camiones: new Set(),
        clientes: new Set(),
        totalLocales: 0,
        totalM3: 0
      });
    }

    const g = groupsMap.get(key);
    if (r.ruta && r.ruta !== '—' && !g.rutas.includes(r.ruta)) {
      g.rutas.push(r.ruta);
    }
    if (r.conductor && r.conductor !== '—') g.conductores.add(r.conductor);
    if (r.auxiliar && r.auxiliar !== 'Sin Auxiliar') g.auxiliares.add(r.auxiliar);
    const cam = limpiarCamionSinPatente(r.camion);
    if (cam && cam !== '—') g.camiones.add(cam);
    if (r.cliente && r.cliente !== '—') g.clientes.add(r.cliente);
    g.totalLocales += Number(r.locales) || 0;
    g.totalM3 += Number(r.m3) || 0;
  });

  // Ordenar por Vuelta 1, Vuelta 2, Vuelta 3... y sin vuelta al final
  return Array.from(groupsMap.values())
    .sort((a, b) => {
      if (!a.n_vuelta && !b.n_vuelta) return 0;
      if (!a.n_vuelta) return 1;
      if (!b.n_vuelta) return -1;
      const numA = parseInt(a.n_vuelta, 10);
      const numB = parseInt(b.n_vuelta, 10);
      if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
      return a.n_vuelta.localeCompare(b.n_vuelta);
    })
    .map(g => ({
      ...g,
      conductoresTexto: Array.from(g.conductores).join(' / ') || '—',
      auxiliaresTexto: Array.from(g.auxiliares).join(' / ') || 'Sin Auxiliar',
      camionesTexto: Array.from(g.camiones).join(' / ') || '—',
      clientesTexto: Array.from(g.clientes).join(', ') || '—',
      totalM3: Number(g.totalM3.toFixed(2))
    }));
}

function mapearRutaLiviana(row, fecha) {
  const referencia =
    row?.ruteo_destino_prioritario ||
    row?.referencia ||
    row?.destino_prioritario ||
    (Array.isArray(row?.paradas) && row.paradas.length > 0
      ? row.paradas[row.paradas.length - 1]?.comuna || row.paradas[row.paradas.length - 1]?.destino
      : '') ||
    '—';

  const auxiliares = [row?.aux1_name, row?.aux2_name]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  const auxiliarTexto = auxiliares.length > 0
    ? auxiliares.join(' / ')
    : (row?.auxiliar || 'Sin Auxiliar');

  const m3Num = Number(row?.m3) || 0;

  return {
    fecha,
    conductor: row?.conductor_name || row?.conductor || '—',
    auxiliar: auxiliarTexto,
    camion: row?.camion || '—',
    tipo_equipo: row?.tipo_equipo || '',
    n_vuelta: row?.n_vuelta ?? '',
    ruta: row?.ruta || '—',
    cliente: row?.operacion || row?.cliente || '—',
    locales: Number(row?.locales) || (Array.isArray(row?.paradas) ? row.paradas.length : 0),
    m3: Number(m3Num.toFixed(2)),
    referencia
  };
}

export default function PortalConductoresMobile() {
  const periodo = useMemo(() => getPeriodoActual(), []);
  const [rutInput, setRutInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [worker, setWorker] = useState(null);
  const [routes, setRoutes] = useState([]);
  const [ausentismoDias, setAusentismoDias] = useState(0);
  const [ausentismoDatesIso, setAusentismoDatesIso] = useState([]);
  const [justifiedDatesIso, setJustifiedDatesIso] = useState([]);
  const [selectedDateIso, setSelectedDateIso] = useState('');
  const [detailPopupType, setDetailPopupType] = useState(null); // null | 'ausentismo' | 'sin_rutas'

  const fetchPortalData = async (rutRaw, forceRefresh = false) => {
    const rutClean = normalizarRut(rutRaw);
    if (rutClean.length < 7) {
      setErrorMsg('Ingresa un RUT válido sin puntos y con guion (ej. 17456789-2).');
      return;
    }

    setErrorMsg('');
    const cacheKey = `${CACHE_PREFIX}${rutClean}_${periodo.key}`;

    if (!forceRefresh) {
      try {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed?.worker && Array.isArray(parsed?.routes)) {
            setWorker(parsed.worker);
            setRoutes(parsed.routes);
            setAusentismoDias(parsed.ausentismoDias || 0);
            setAusentismoDatesIso(Array.isArray(parsed.ausentismoDatesIso) ? parsed.ausentismoDatesIso : []);
            setJustifiedDatesIso(Array.isArray(parsed.justifiedDatesIso) ? parsed.justifiedDatesIso : []);
            return;
          }
        }
      } catch (e) {}
    }

    setLoading(true);
    try {
      // 1. Validar RUT en Gestión Dotación (staff)
      const variantes = generarVariantesRut(rutRaw);
      let { data: staffRows, error: staffErr } = await supabase
        .from('staff')
        .select('id, rut, name, role, status')
        .in('rut', variantes)
        .limit(1);

      if (staffErr) throw staffErr;

      let matchedStaff = staffRows?.[0] || null;

      // Fallback mínimo si en BD fue guardado con otro formato de puntos/espacios
      if (!matchedStaff) {
        const { data: allActive, error: allErr } = await supabase
          .from('staff')
          .select('id, rut, name, role, status');
        if (allErr) throw allErr;
        matchedStaff = (allActive || []).find(s => normalizarRut(s.rut) === rutClean) || null;
      }

      if (!matchedStaff) {
        setErrorMsg('RUT no encontrado en Gestión Dotación.');
        setLoading(false);
        return;
      }

      // 2. Consultar asistencia del periodo en attendance (Ausente + Licencia médica, Vacaciones, Permisos)
      const { data: attRows, error: attErr } = await supabase
        .from('attendance')
        .select('date, service_type')
        .eq('staff_id', matchedStaff.id)
        .gte('date', periodo.startIso)
        .lte('date', periodo.todayIso);

      if (attErr) throw attErr;
      let absCount = 0;
      const absDates = [];
      const justDates = [];
      (attRows || []).forEach(row => {
        const stNorm = normalizarTexto(row?.service_type);
        if (stNorm === 'ausente') {
          absCount += 1;
          if (row?.date) {
            absDates.push(String(row.date).slice(0, 10));
          }
        }
        if (ESTADOS_JUSTIFICADOS_SIN_RUTAS.has(stNorm) && row?.date) {
          justDates.push(String(row.date).slice(0, 10));
        }
      });

      // 3. Consultar rutas del periodo actual (preferir RPC filtrada en servidor; fallback acotado al periodo)
      let workerRoutes = [];
      let rpcSucceeded = false;

      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('get_worker_routes_period', {
          p_worker_name: matchedStaff.name,
          p_dates: periodo.datesDmy
        });

        if (!rpcErr && Array.isArray(rpcData)) {
          rpcSucceeded = true;
          workerRoutes = rpcData.map(item => mapearRutaLiviana(item, item.fecha));
        }
      } catch (e) {}

      if (!rpcSucceeded) {
        const { data: planRows, error: planErr } = await supabase
          .from('planning_assignments')
          .select('fecha, assignments')
          .in('fecha', periodo.datesDmy);

        if (planErr) throw planErr;

        (planRows || []).forEach(dayRow => {
          if (!dayRow?.fecha || !Array.isArray(dayRow.assignments)) return;
          dayRow.assignments.forEach(r => {
            if (coincideEnRuta(r, rutClean, matchedStaff.name)) {
              workerRoutes.push(mapearRutaLiviana(r, dayRow.fecha));
            }
          });
        });
      }

      // Ordenar de la fecha más reciente a la más antigua
      workerRoutes.sort((a, b) => parseDmyTs(b.fecha) - parseDmyTs(a.fecha));

      const workerProfile = {
        id: matchedStaff.id,
        name: matchedStaff.name,
        rut: formatearRut(matchedStaff.rut || rutRaw)
      };

      setWorker(workerProfile);
      setRoutes(workerRoutes);
      setAusentismoDias(absCount);
      setAusentismoDatesIso(absDates);
      setJustifiedDatesIso(justDates);

      try {
        sessionStorage.setItem(cacheKey, JSON.stringify({
          worker: workerProfile,
          routes: workerRoutes,
          ausentismoDias: absCount,
          ausentismoDatesIso: absDates,
          justifiedDatesIso: justDates
        }));
      } catch (e) {}
    } catch (err) {
      console.error('[PortalMobile] Error cargando datos:', err);
      setErrorMsg('No se pudo consultar la información. Revisa tu conexión e intenta nuevamente.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoginSubmit = (e) => {
    e.preventDefault();
    fetchPortalData(rutInput, false);
  };

  const handleLogout = () => {
    setWorker(null);
    setRoutes([]);
    setAusentismoDias(0);
    setAusentismoDatesIso([]);
    setJustifiedDatesIso([]);
    setSelectedDateIso('');
    setDetailPopupType(null);
    setErrorMsg('');
  };

  const totalViajes = useMemo(() => calcularViajes(routes), [routes]);
  const diasSinRutasList = useMemo(() => {
    const diasConViajes = new Set(routes.map(r => r.fecha));
    const justSet = new Set(justifiedDatesIso);
    return periodo.datesInfo
      .filter(d => !d.isSunday && !justSet.has(d.iso) && !diasConViajes.has(d.dmy))
      .map(d => ({
        iso: d.iso,
        dmy: d.dmy,
        diaSemana: getDiaSemanaDmy(d.dmy)
      }))
      .sort((a, b) => b.iso.localeCompare(a.iso));
  }, [routes, justifiedDatesIso, periodo.datesInfo]);

  const diasSinRutas = diasSinRutasList.length;

  const ausentismoDatesList = useMemo(() => {
    return Array.from(new Set(ausentismoDatesIso))
      .filter(Boolean)
      .map(iso => {
        const [y, m, d] = iso.split('-');
        const dmy = `${d}-${m}-${y}`;
        return {
          iso,
          dmy,
          diaSemana: getDiaSemanaDmy(dmy)
        };
      })
      .sort((a, b) => b.iso.localeCompare(a.iso));
  }, [ausentismoDatesIso]);

  const filteredRoutes = useMemo(() => {
    if (!selectedDateIso) return routes;
    const [y, m, d] = selectedDateIso.split('-');
    const targetDmy = `${d}-${m}-${y}`;
    return routes.filter(r => r.fecha === targetDmy);
  }, [routes, selectedDateIso]);

  const groupedByDate = useMemo(() => {
    const map = new Map();
    filteredRoutes.forEach(r => {
      if (!map.has(r.fecha)) map.set(r.fecha, []);
      map.get(r.fecha).push(r);
    });
    return Array.from(map.entries());
  }, [filteredRoutes]);

  // VISTA 1: LOGIN POR RUT
  if (!worker) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-3xl shadow-xl p-7 sm:p-10 space-y-6">
          <div className="space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-blue-600 text-white flex items-center justify-center font-black text-xl shadow-sm">
              KL
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Portal de Rutas</h1>
            <p className="text-sm sm:text-base text-slate-500 leading-relaxed">
              Ingresa con tu <strong>RUT</strong> (sin puntos y con guion) registrado en Gestión Dotación para revisar tus rutas del periodo vigente ({periodo.label}).
            </p>
          </div>

          <form onSubmit={handleLoginSubmit} className="space-y-5">
            <div className="space-y-2">
              <label htmlFor="portal-rut-input" className="block text-sm font-semibold text-slate-700">
                RUT (sin puntos y con guion)
              </label>
              <input
                id="portal-rut-input"
                type="text"
                required
                autoComplete="off"
                placeholder="Ej: 17456789-2"
                value={rutInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  const clean = normalizarRut(raw);
                  setRutInput(clean.length >= 2 ? formatearRut(clean) : clean);
                }}
                className="w-full px-4 py-3.5 text-base font-mono rounded-2xl bg-slate-50 border border-slate-200 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {errorMsg && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                <AlertCircle size={17} className="shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-5 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-semibold text-base transition-colors cursor-pointer"
            >
              {loading ? 'Consultando...' : 'Ingresar a mis rutas'}
            </button>
          </form>

          <p className="text-center text-xs text-slate-400">
            Acceso por RUT • Solo periodo actual
          </p>
        </div>
      </div>
    );
  }

  // VISTA 2: HISTÓRICO MOBILE (SOLO PERIODO ACTUAL)
  return (
    <div className="min-h-screen bg-slate-100 flex justify-center">
      <div className="w-full max-w-md bg-white min-h-screen sm:min-h-0 sm:my-4 sm:rounded-3xl sm:border sm:border-slate-200 sm:shadow-xl flex flex-col overflow-hidden">
        
        {/* Cabecera: Nombre + Periodo actual al lado + RUT + Botones */}
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-sm font-bold text-slate-900 truncate">{worker.name}</p>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 shrink-0">
                {periodo.label}
              </span>
            </div>
            <p className="text-xs font-mono text-slate-500 truncate">RUT: {worker.rut}</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => fetchPortalData(worker.rut, true)}
              disabled={loading}
              title="Actualizar"
              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <LogOut size={13} />
              <span>Salir</span>
            </button>
          </div>
        </div>

        {/* Buscador de fecha arriba + 3 tarjetas KPI horizontales */}
        <div className="p-4 space-y-3 border-b border-slate-200">
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200">
            <label htmlFor="portal-date-filter" className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 shrink-0">
              <Calendar size={14} className="text-blue-600" />
              <span>Buscar fecha</span>
            </label>
            <div className="flex items-center gap-2 min-w-0">
              <input
                id="portal-date-filter"
                type="date"
                min={periodo.startIso}
                max={periodo.endIso}
                value={selectedDateIso}
                onChange={(e) => setSelectedDateIso(e.target.value)}
                className="px-2 py-1 text-xs rounded-lg bg-white border border-slate-200 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              {selectedDateIso && (
                <button
                  type="button"
                  onClick={() => setSelectedDateIso('')}
                  className="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer shrink-0"
                >
                  Todas
                </button>
              )}
            </div>
          </div>

          {/* 3 Tarjetas KPI horizontales */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-center">
              <div className="text-base font-bold text-slate-900">{totalViajes}</div>
              <div className="text-[11px] font-semibold text-slate-700">Viajes</div>
              <div className="text-[10px] text-slate-500">N° Vuelta/día</div>
            </div>
            <button
              type="button"
              onClick={() => ausentismoDias > 0 && setDetailPopupType('ausentismo')}
              disabled={ausentismoDias === 0}
              className={`p-2 rounded-xl bg-amber-50/70 border border-amber-200 text-center transition-all ${
                ausentismoDias > 0
                  ? 'cursor-pointer hover:bg-amber-100/80 hover:border-amber-300 active:scale-[0.98]'
                  : 'cursor-default'
              }`}
            >
              <div className="text-base font-bold text-amber-700">{ausentismoDias}</div>
              <div className={`text-[11px] font-semibold text-amber-900 ${ausentismoDias > 0 ? 'underline decoration-amber-400 underline-offset-2' : ''}`}>
                Ausentismo
              </div>
              <div className="text-[10px] text-amber-700">
                {ausentismoDias > 0 ? 'Ver días' : 'Ausente'}
              </div>
            </button>
            <button
              type="button"
              onClick={() => diasSinRutas > 0 && setDetailPopupType('sin_rutas')}
              disabled={diasSinRutas === 0}
              className={`p-2 rounded-xl bg-slate-50 border border-slate-200 text-center transition-all ${
                diasSinRutas > 0
                  ? 'cursor-pointer hover:bg-slate-100 hover:border-slate-300 active:scale-[0.98]'
                  : 'cursor-default'
              }`}
            >
              <div className="text-base font-bold text-slate-600">{diasSinRutas}</div>
              <div className={`text-[11px] font-semibold text-slate-700 ${diasSinRutas > 0 ? 'underline decoration-slate-400 underline-offset-2' : ''}`}>
                Sin rutas
              </div>
              <div className="text-[10px] text-slate-500">
                {diasSinRutas > 0 ? `Ver días (${periodo.diasSinDomingos}d)` : `De ${periodo.diasSinDomingos} días`}
              </div>
            </button>
          </div>
        </div>

        {/* Lista de rutas agrupadas por día (sin despliegue de paradas; sin Rampla, CJ, Transportista ni Kg) */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {groupedByDate.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-2xl">
              {selectedDateIso
                ? 'No tienes rutas registradas en la fecha seleccionada.'
                : 'No hay rutas registradas en el periodo actual.'}
            </div>
          ) : (
            groupedByDate.map(([fecha, items]) => {
              const vueltasConsolidadas = consolidarPorVuelta(items);
              const viajesDia = calcularViajes(items);
              const diaSemana = getDiaSemanaDmy(fecha);
              return (
                <div key={fecha} className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-500 px-1">
                    <span>{diaSemana} {fecha}</span>
                    <span>
                      {viajesDia} {viajesDia === 1 ? 'viaje' : 'viajes'} • {items.length} {items.length === 1 ? 'ruta' : 'rutas'}
                    </span>
                  </div>

                  {vueltasConsolidadas.map((v, idx) => (
                    <div
                      key={`${fecha}-vuelta-${v.n_vuelta || idx}`}
                      className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5"
                    >
                      {/* Cabecera: Vuelta + Rutas */}
                      <div className="flex items-start justify-between gap-2">
                        <span className="px-2.5 py-0.5 rounded-lg bg-blue-600 text-white font-bold text-xs shrink-0">
                          {v.n_vuelta ? `Vuelta ${v.n_vuelta}` : 'Sin vuelta'}
                        </span>
                        <div className="flex flex-wrap justify-end gap-1">
                          {v.rutas.length > 0 ? v.rutas.map(ruta => (
                            <span
                              key={ruta}
                              className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-xs font-bold text-slate-800"
                            >
                              Ruta {ruta}
                            </span>
                          )) : (
                            <span className="text-xs text-slate-400">Sin ruta</span>
                          )}
                        </div>
                      </div>

                      {/* Conductor, Auxiliar, Camión (sin patente) y Clientes */}
                      <div className="space-y-1 text-xs">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <User size={12} className="text-slate-400 shrink-0" />
                          <span className="text-slate-500 shrink-0">Conductor:</span>
                          <span className="font-semibold text-slate-800 truncate">{v.conductoresTexto}</span>
                        </div>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <User size={12} className="text-slate-300 shrink-0" />
                          <span className="text-slate-500 shrink-0">Auxiliar:</span>
                          <span className="font-semibold text-slate-800 truncate">{v.auxiliaresTexto}</span>
                        </div>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Truck size={12} className="text-emerald-600 shrink-0" />
                          <span className="text-slate-500 shrink-0">Camión:</span>
                          <span className="font-semibold text-slate-800 truncate">{v.camionesTexto}</span>
                        </div>
                        <div className="pt-0.5 min-w-0">
                          <span className="text-slate-500">Clientes: </span>
                          <span className="font-semibold text-slate-800">{v.clientesTexto}</span>
                        </div>
                      </div>

                      {/* Totales de la vuelta */}
                      <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs font-mono text-slate-700">
                        <span>Total locales: <strong>{v.totalLocales}</strong></span>
                        <span>Total m³: <strong>{v.totalM3}</strong></span>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Pop-up de detalle de días (Ausentismo / Sin rutas) */}
      {detailPopupType && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setDetailPopupType(null)}
        >
          <div
            className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={`px-4 py-3 border-b flex items-center justify-between ${
              detailPopupType === 'ausentismo'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-slate-50 border-slate-200 text-slate-900'
            }`}>
              <div>
                <h2 className="text-sm font-bold">
                  {detailPopupType === 'ausentismo' ? 'Días de Ausentismo' : 'Días Sin Rutas'}
                </h2>
                <p className="text-[11px] opacity-80">{periodo.label}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailPopupType(null)}
                className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer"
                aria-label="Cerrar"
              >
                <X size={16} />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto p-3 space-y-1.5">
              {(detailPopupType === 'ausentismo' ? ausentismoDatesList : diasSinRutasList).map((item) => (
                <div
                  key={item.iso}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                    detailPopupType === 'ausentismo'
                      ? 'bg-amber-50/50 border-amber-200/80 text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-800'
                  }`}
                >
                  <span className="font-semibold">{item.diaSemana}</span>
                  <span className="font-mono font-bold">{item.dmy}</span>
                </div>
              ))}
            </div>

            <div className="px-4 py-2.5 border-t border-slate-100 bg-slate-50 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">
                Total: {detailPopupType === 'ausentismo' ? ausentismoDias : diasSinRutas} día(s)
              </span>
              <button
                type="button"
                onClick={() => setDetailPopupType(null)}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
