import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import {
  Activity, Truck, Users, CheckCircle2, AlertTriangle, Calendar,
  RefreshCw, Download, ShieldCheck, Wrench, Clock, TrendingUp,
  Layers, FileWarning, BarChart3, Zap, Droplets
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { supabase } from '../lib/supabase';
import {
  useFleetStore, isVehicleExternal, isVehicleBaja,
  isVehicleEnTaller, getVehicleTallerDays
} from '../store/fleetStore';
import { useStaffStore, isStaffExternal } from '../store/staffStore';
import { useAttendanceStore } from '../store/attendanceStore';
import { usePlanningStore, normalizeDate } from '../store/planningStore';
import { useTiendasCriticasStore, normalizeDestino } from '../store/tiendasCriticasStore';
import { parseDocDate, getCertExpirationInfo } from './FleetDashboard';
import { clasificarClientePetrolera, normalizarCuenta, inferirCuentaDesdeDestino } from './EstatusDiario';
import { getBriefingOperation } from './Briefing';
import { matchVehicleByCode, normalizeVehicleCode } from '../lib/vehicleMatcher';
import { Button } from './ui/Button';

const TABS = [
  { id: 'flota', label: 'Flota y Continuidad', icon: Truck },
  { id: 'dotacion', label: 'Dotación y Cobertura', icon: Users },
  { id: 'servicio', label: 'Cumplimiento y Servicio', icon: CheckCircle2 },
  { id: 'procesos', label: 'Planificación y Procesos', icon: Layers }
];

const WINDOW_OPTIONS = [
  { value: 1, label: 'Ayer', isYesterday: true },
  { value: 7, label: 'Últimos 7 días' },
  { value: 15, label: 'Últimos 15 días' },
  { value: 30, label: 'Últimos 30 días' }
];

function isVehicleRM(f) {
  const reg = String(f?.region || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
  return (
    reg === 'RM' ||
    reg === 'R.M' ||
    reg === 'R.M.' ||
    reg === 'XIII' ||
    reg.includes('METROPOLITANA') ||
    reg.includes('SANTIAGO')
  );
}

function isCamionRM(f) {
  if (!isVehicleRM(f)) return false;
  const t = String(f?.type || '').toLowerCase();
  if (t.includes('tracto') || t.includes('rampla') || t.includes('semiremolque') || t.includes('semirremolque')) {
    return false;
  }
  return true;
}

function getTruckCode(f) {
  return f?.internal_number || f?.plate || '-';
}

const WEEKDAYS_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const DOC_FIELDS = [
  { key: 'rt_date', label: 'Revisión Técnica' },
  { key: 'gases_date', label: 'Gases' },
  { key: 'pc_date', label: 'Permiso Circulación' },
  { key: 'soap_date', label: 'SOAP' },
  { key: 'carnes_date', label: 'Res. Carnes / Alimentos' },
  { key: 'resolution', label: 'Resolución Sanitaria' }
];

function getIsoDaysAgo(daysAgo) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getInclusiveDaysBetween(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  const s = new Date(`${startIso}T00:00:00`);
  const e = new Date(`${endIso}T00:00:00`);
  if (isNaN(s.getTime()) || isNaN(e.getTime())) return 0;
  return Math.floor((e - s) / (1000 * 60 * 60 * 24)) + 1;
}

function getDiffDaysFromRef(dateStr, refIso) {
  if (!dateStr) return null;
  const clean = parseDocDate(dateStr) || String(dateStr).trim();
  const target = new Date(clean);
  if (isNaN(target.getTime())) return null;
  const ref = refIso ? new Date(`${refIso}T00:00:00`) : new Date();
  if (isNaN(ref.getTime())) return null;
  ref.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.ceil((target - ref) / (1000 * 60 * 60 * 24));
}

function getCertExpirationAtRef(dateStr, refIso) {
  const info = getCertExpirationInfo(dateStr);
  if (!info?.expirationDate) return { diffDays: null };
  const ref = refIso ? new Date(`${refIso}T00:00:00`) : new Date();
  if (isNaN(ref.getTime())) return { diffDays: info.diffDays };
  ref.setHours(0, 0, 0, 0);

  // Si la emisión del certificado es posterior a la fecha de referencia, aún no existía en esa fecha
  const cleanStr = String(dateStr).trim().split(' ')[0].split('T')[0];
  const parsedCert = parseDocDate(cleanStr) || cleanStr;
  const certDate = new Date(`${parsedCert}T00:00:00`);
  if (!isNaN(certDate.getTime()) && certDate > ref) {
    return { diffDays: null };
  }

  const targetExp = new Date(info.expirationDate);
  targetExp.setHours(0, 0, 0, 0);
  return { diffDays: Math.ceil((targetExp - ref) / (1000 * 60 * 60 * 24)) };
}

function dmyToIso(dmy) {
  if (!dmy) return null;
  const norm = normalizeDate(dmy);
  const parts = String(norm).split('-');
  if (parts.length === 3) {
    if (parts[0].length === 4) return `${parts[0]}-${parts[1]}-${parts[2]}`;
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return null;
}

function KpiCard({ title, value, subtitle, tone = 'slate', icon: Icon }) {
  const toneStyles = {
    slate: 'bg-white border-slate-200 text-slate-800',
    blue: 'bg-blue-50/60 border-blue-200 text-blue-900',
    emerald: 'bg-emerald-50/60 border-emerald-200 text-emerald-900',
    amber: 'bg-amber-50/70 border-amber-200 text-amber-900',
    rose: 'bg-rose-50/70 border-rose-200 text-rose-900'
  };
  const iconStyles = {
    slate: 'bg-slate-100 text-slate-600',
    blue: 'bg-blue-100 text-blue-700',
    emerald: 'bg-emerald-100 text-emerald-700',
    amber: 'bg-amber-100 text-amber-700',
    rose: 'bg-rose-100 text-rose-700'
  };

  return (
    <div className={`rounded-xl border p-4 shadow-2xs transition-colors ${toneStyles[tone] || toneStyles.slate}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider opacity-70 truncate">{title}</p>
          <p className="mt-1 text-2xl font-black tracking-tight">{value}</p>
          {subtitle && <p className="mt-1 text-xs opacity-75 leading-snug">{subtitle}</p>}
        </div>
        {Icon && (
          <div className={`p-2 rounded-lg shrink-0 ${iconStyles[tone] || iconStyles.slate}`}>
            <Icon className="w-4 h-4" />
          </div>
        )}
      </div>
    </div>
  );
}

export default function Indicadores() {
  const [activeTab, setActiveTab] = useState('flota');
  const [startDate, setStartDate] = useState(() => getIsoDaysAgo(14));
  const [endDate, setEndDate] = useState(() => getIsoDaysAgo(0));
  const [windowDays, setWindowDays] = useState(15);
  const [includeSaturdays, setIncludeSaturdays] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [estatusSnapshot, setEstatusSnapshot] = useState(null);
  const [estatusHistList, setEstatusHistList] = useState([]);
  const [washRecords, setWashRecords] = useState([]);
  const [lastLoadedRange, setLastLoadedRange] = useState('');

  const fleetList = useFleetStore((s) => s.fleetList);
  const fetchFleet = useFleetStore((s) => s.fetchFleet);
  const staffList = useStaffStore((s) => s.staffList);
  const fetchStaff = useStaffStore((s) => s.fetchStaff);
  const attendanceList = useAttendanceStore((s) => s.attendanceList);
  const fetchAttendanceByDateRange = useAttendanceStore((s) => s.fetchAttendanceByDateRange);
  const transmittedAssignments = usePlanningStore((s) => s.transmittedAssignments);
  const changeHistoryList = usePlanningStore((s) => s.changeHistoryList);
  const loadChangeHistory = usePlanningStore((s) => s.loadChangeHistory);
  const tiendasCriticas = useTiendasCriticasStore((s) => s.tiendas);

  const hasFetchedInitialRef = useRef(false);
  const hasFetchedWashRef = useRef(false);

  // Carga bajo demanda y acotada (máximo 31 días): evita consultas repetidas o Realtime adicional
  const loadWindowData = useCallback(async (sIso, eIso, forceRefresh = false) => {
    const span = getInclusiveDaysBetween(sIso, eIso);
    if (span <= 0) {
      toast.error('La fecha de inicio no puede ser mayor a la fecha de término.');
      return;
    }
    if (span > 31) {
      toast.warning('El rango máximo permitido es de 1 mes (31 días) para mantener bajo consumo.');
      return;
    }

    const rangeKey = `${sIso}_${eIso}`;
    setIsRefreshing(true);
    try {
      const tasks = [];

      if (forceRefresh || !fleetList || fleetList.length === 0) {
        tasks.push(fetchFleet());
      }
      if (forceRefresh || !staffList || staffList.length === 0) {
        tasks.push(fetchStaff());
      }
      if (forceRefresh || lastLoadedRange !== rangeKey) {
        tasks.push(fetchAttendanceByDateRange(sIso, eIso));
      }
      if (forceRefresh || !changeHistoryList || changeHistoryList.length === 0) {
        tasks.push(loadChangeHistory?.());
      }

      // Leer registros de Certificación de lavado (registro_servicios_flota)
      if (forceRefresh || !hasFetchedWashRef.current) {
        tasks.push(
          supabase
            .from('registro_servicios_flota')
            .select('id, camion, fecha_registro')
            .order('fecha_registro', { ascending: false })
            .then(({ data, error }) => {
              if (!error && Array.isArray(data)) {
                setWashRecords(data);
                hasFetchedWashRef.current = true;
              }
            })
            .catch(() => {})
        );
      }

      // Leer corte actual (__estatus_diario__) + histórico liviano del rango (__estatus_hist__*)
      tasks.push(
        supabase
          .from('planning_assignments')
          .select('fecha, assignments, updated_at')
          .or(`fecha.eq.__estatus_diario__,and(fecha.gte.__estatus_hist__${sIso},fecha.lte.__estatus_hist__${eIso})`)
          .then(({ data }) => {
            if (!Array.isArray(data)) return;
            const hist = [];
            data.forEach((row) => {
              if (row.fecha === '__estatus_diario__' && row.assignments) {
                setEstatusSnapshot(row.assignments);
              } else if (String(row.fecha || '').startsWith('__estatus_hist__') && row.assignments) {
                hist.push(row.assignments);
              }
            });
            setEstatusHistList(hist);
          })
          .catch(() => {})
      );

      await Promise.all(tasks);
      setLastLoadedRange(rangeKey);
      setWindowDays(span);
    } catch (err) {
      console.warn('Error cargando indicadores:', err);
      toast.error('No se pudieron actualizar todos los indicadores.');
    } finally {
      setIsRefreshing(false);
    }
  }, [fleetList, staffList, lastLoadedRange, changeHistoryList, fetchFleet, fetchStaff, fetchAttendanceByDateRange, loadChangeHistory]);

  useEffect(() => {
    if (!hasFetchedInitialRef.current) {
      hasFetchedInitialRef.current = true;
      loadWindowData(startDate, endDate, false);
    }
  }, [loadWindowData, startDate, endDate]);

  const handlePresetOption = (opt) => {
    if (opt.isYesterday) {
      const yIso = getIsoDaysAgo(1);
      setStartDate(yIso);
      setEndDate(yIso);
      loadWindowData(yIso, yIso, false);
      return;
    }
    const newStart = getIsoDaysAgo(opt.value - 1);
    const newEnd = getIsoDaysAgo(0);
    setStartDate(newStart);
    setEndDate(newEnd);
    loadWindowData(newStart, newEnd, false);
  };

  const handleApplyCustomRange = (newStart, newEnd) => {
    setStartDate(newStart);
    setEndDate(newEnd);
    const span = getInclusiveDaysBetween(newStart, newEnd);
    if (span >= 1 && span <= 31) {
      loadWindowData(newStart, newEnd, false);
    }
  };

  // ============================================================================
  // 1. INDICADORES DE FLOTA Y CONTINUIDAD (SOLO CAMIONES EN RM)
  // ============================================================================
  const fleetMetrics = useMemo(() => {
    const refIso = endDate || getIsoDaysAgo(0);
    const activeFleet = (fleetList || []).filter((f) => !isVehicleBaja(f) && isCamionRM(f));
    const ownFleet = activeFleet.filter((f) => !isVehicleExternal(f));
    const extFleet = activeFleet.filter((f) => isVehicleExternal(f));

    const inTaller = ownFleet.filter((f) => {
      if (!isVehicleEnTaller(f)) return false;
      const entryIso = f.fecha_ingreso_taller ? (dmyToIso(f.fecha_ingreso_taller) || parseDocDate(f.fecha_ingreso_taller)) : null;
      if (entryIso && entryIso > refIso) return false;
      return true;
    });

    const tallerDetails = inTaller
      .map((f) => {
        const entryIso = f.fecha_ingreso_taller ? (dmyToIso(f.fecha_ingreso_taller) || parseDocDate(f.fecha_ingreso_taller)) : null;
        const daysAtRef = entryIso
          ? Math.max(0, getInclusiveDaysBetween(entryIso, refIso) - 1)
          : (getVehicleTallerDays(f) ?? 0);
        return {
          code: getTruckCode(f),
          plate: f.plate,
          vehicleType: f.type || '-',
          days: daysAtRef
        };
      })
      .sort((a, b) => b.days - a.days);

    const avgTallerDays = tallerDetails.length > 0
      ? (tallerDetails.reduce((acc, t) => acc + t.days, 0) / tallerDetails.length).toFixed(1)
      : '0.0';

    const docAlerts = [];
    let expiredDocs = 0;
    let expiring15 = 0;
    let expiring30 = 0;

    ownFleet.forEach((v) => {
      const truckCode = getTruckCode(v);
      DOC_FIELDS.forEach((doc) => {
        const diff = getDiffDaysFromRef(v[doc.key], refIso);
        if (diff === null) return;
        if (diff < 0) {
          expiredDocs += 1;
          docAlerts.push({ code: truckCode, doc: doc.label, days: diff, status: 'Vencido', operation: v.operation || '-' });
        } else if (diff <= 15) {
          expiring15 += 1;
          docAlerts.push({ code: truckCode, doc: doc.label, days: diff, status: '0-15 días', operation: v.operation || '-' });
        } else if (diff <= 30) {
          expiring30 += 1;
          docAlerts.push({ code: truckCode, doc: doc.label, days: diff, status: '16-30 días', operation: v.operation || '-' });
        }
      });
    });

    docAlerts.sort((a, b) => a.days - b.days);

    let washExpired = 0;
    let washExpiring7 = 0;
    let washValid = 0;
    let washMissing = 0;

    // Indexar registros de Certificación de lavado (registro_servicios_flota)
    const washedVehicleIds = new Set();
    const washedCodes = new Set();
    (washRecords || []).forEach((rec) => {
      const matched = matchVehicleByCode(rec.camion, '', fleetList);
      if (matched?.id) washedVehicleIds.add(matched.id);
      const normCamion = normalizeVehicleCode(rec.camion);
      if (normCamion) washedCodes.add(normCamion);
    });

    const unwashedTrucks = [];

    ownFleet.forEach((v) => {
      const info = getCertExpirationAtRef(v.ultima_certificacion || v.fecha_ultimo_lavado, refIso);
      if (info.diffDays === null) {
        washMissing += 1;
      } else if (info.diffDays < 0) {
        washExpired += 1;
      } else if (info.diffDays <= 7) {
        washExpiring7 += 1;
      } else {
        washValid += 1;
      }

      const normInt = normalizeVehicleCode(v.internal_number);
      const normPlate = normalizeVehicleCode(v.plate);
      const hasWashRecord =
        (v.id && washedVehicleIds.has(v.id)) ||
        (normInt && washedCodes.has(normInt)) ||
        (normPlate && washedCodes.has(normPlate)) ||
        Boolean(v.fecha_ultimo_lavado && String(v.fecha_ultimo_lavado).trim()) ||
        Boolean(v.ultima_certificacion && String(v.ultima_certificacion).trim());

      if (!hasWashRecord) {
        unwashedTrucks.push({
          code: getTruckCode(v),
          plate: v.plate || '-',
          vehicleType: v.type || '-',
          operation: v.operation || '-',
          inTaller: isVehicleEnTaller(v)
        });
      }
    });

    unwashedTrucks.sort((a, b) =>
      String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true, sensitivity: 'base' })
    );

    const operationalOwn = Math.max(0, ownFleet.length - inTaller.length);
    const availabilityPct = ownFleet.length > 0
      ? ((operationalOwn / ownFleet.length) * 100).toFixed(1)
      : '0.0';

    return {
      totalActive: activeFleet.length,
      ownCount: ownFleet.length,
      extCount: extFleet.length,
      inTallerCount: inTaller.length,
      operationalOwn,
      availabilityPct,
      avgTallerDays,
      tallerDetails: tallerDetails.slice(0, 10),
      expiredDocs,
      expiring15,
      expiring30,
      docAlerts: docAlerts.slice(0, 15),
      washExpired,
      washExpiring7,
      washValid,
      washMissing,
      unwashedTrucks
    };
  }, [fleetList, washRecords, startDate, endDate]);

  // ============================================================================
  // 2. INDICADORES DE DOTACIÓN, ASISTENCIA Y COBERTURA
  // ============================================================================
  const staffMetrics = useMemo(() => {
    const startIso = startDate;
    const endIso = endDate;

    const cleanRut = (r) => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase();
    const cleanName = (n) => String(n || '').trim().toUpperCase();

    const ownStaff = (staffList || []).filter(
      (s) => !isStaffExternal(s) && String(s.status || 'Activo').trim().toLowerCase() !== 'inactivo'
    );
    const ownStaffMap = new Map(ownStaff.map((s) => [s.id, s]));

    // Indexar asistencia explícita normalizando fecha a YYYY-MM-DD
    const explicitKeySet = new Set();
    const windowAttendance = [];

    (attendanceList || []).forEach((a) => {
      const iso = String(a.date || '').slice(0, 10);
      if (!iso || iso < startIso || iso > endIso || !ownStaffMap.has(a.staff_id)) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }
      explicitKeySet.add(`${a.staff_id}:::${iso}`);
      windowAttendance.push({ ...a, date: iso });
    });

    // Respaldo igual que Dashboard.jsx: si no hay fila explícita en attendance pero tiene ruta en transmittedAssignments, contar como Trabajado
    Object.entries(transmittedAssignments || {}).forEach(([dateKey, routes]) => {
      if (!Array.isArray(routes)) return;
      const iso = dmyToIso(dateKey);
      if (!iso || iso < startIso || iso > endIso) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }
      routes.forEach((r) => {
        if (!r.ruta && !r.route && !r.patente && !r.camion) return;
        const cRut = cleanRut(r.conductor_rut);
        const cName = cleanName(r.conductor_name || r.conductor);
        const a1Rut = cleanRut(r.aux1_rut);
        const a1Name = cleanName(r.aux1_name);
        const a2Rut = cleanRut(r.aux2_rut);
        const a2Name = cleanName(r.aux2_name);

        ownStaff.forEach((s) => {
          const k = `${s.id}:::${iso}`;
          if (explicitKeySet.has(k)) return;
          const sRut = cleanRut(s.rut);
          const sName = cleanName(s.name);
          const matched =
            (cRut && sRut === cRut) || (cName && sName === cName) ||
            (a1Rut && sRut === a1Rut) || (a1Name && sName === a1Name) ||
            (a2Rut && sRut === a2Rut) || (a2Name && sName === a2Name);
          if (matched) {
            explicitKeySet.add(k);
            windowAttendance.push({ staff_id: s.id, date: iso, service_type: 'Trabajado' });
          }
        });
      });
    });

    const counts = {
      Trabajando: 0,
      Disponible: 0,
      Ausente: 0,
      Licencia: 0,
      Vacaciones: 0,
      Permiso: 0
    };

    const byRole = {};
    const byWeekday = Array.from({ length: 7 }, (_, i) => ({
      day: WEEKDAYS_ES[i],
      ausencias: 0,
      ausencia: 0,
      licencia: 0,
      total: 0
    }));
    const workerLoad = {};
    const workerWorkedDates = {};
    const availableByDate = {};

    windowAttendance.forEach((a) => {
      const st = a.service_type;
      const person = ownStaffMap.get(a.staff_id);
      const role = person?.role || 'Sin rol';

      if (!byRole[role]) {
        byRole[role] = { role, total: 0, ausencias: 0, trabajado: 0, disponible: 0 };
      }
      byRole[role].total += 1;

      const dObj = new Date(`${a.date}T12:00:00`);
      const wd = isNaN(dObj.getTime()) ? 0 : dObj.getDay();
      byWeekday[wd].total += 1;

      if (st === 'Trabajando' || st === 'Trabajado') {
        counts.Trabajando += 1;
        byRole[role].trabajado += 1;
        workerLoad[a.staff_id] = (workerLoad[a.staff_id] || 0) + 1;
        if (!workerWorkedDates[a.staff_id]) workerWorkedDates[a.staff_id] = [];
        workerWorkedDates[a.staff_id].push(a.date);
      } else if (st === 'Disponible') {
        counts.Disponible += 1;
        byRole[role].disponible += 1;
        availableByDate[a.date] = (availableByDate[a.date] || 0) + 1;
      } else if (st === 'Ausente') {
        counts.Ausente += 1;
        byRole[role].ausencias += 1;
        byWeekday[wd].ausencias += 1;
        byWeekday[wd].ausencia += 1;
      } else if (st === 'Licencia') {
        counts.Licencia += 1;
        byRole[role].ausencias += 1;
        byWeekday[wd].ausencias += 1;
        byWeekday[wd].licencia += 1;
      } else if (st === 'Vacaciones') {
        counts.Vacaciones += 1;
      } else if (String(st).startsWith('Permiso')) {
        counts.Permiso += 1;
        if (st === 'Permiso sin goce') {
          byRole[role].ausencias += 1;
          byWeekday[wd].ausencias += 1;
          byWeekday[wd].ausencia += 1;
        }
      }
    });

    const totalRecords = windowAttendance.length;
    const totalAbsences = counts.Ausente + counts.Licencia;
    const absenteeismPct = totalRecords > 0 ? ((totalAbsences / totalRecords) * 100).toFixed(1) : '0.0';

    // Cruce con planificación en la misma ventana: porcentaje de utilización de externos
    const fleetLookup = new Map();
    (fleetList || []).forEach((f) => {
      if (f.plate) fleetLookup.set(String(f.plate).trim().toUpperCase(), f);
      if (f.internal_number) fleetLookup.set(String(f.internal_number).trim().toUpperCase(), f);
    });
    const extStaffRutSet = new Set(
      (staffList || []).filter((s) => isStaffExternal(s)).map((s) => cleanRut(s.rut)).filter(Boolean)
    );
    const extStaffNameSet = new Set(
      (staffList || []).filter((s) => isStaffExternal(s)).map((s) => cleanName(s.name)).filter(Boolean)
    );

    let totalRoutes = 0;
    let extRoutes = 0;

    Object.entries(transmittedAssignments || {}).forEach(([dateKey, routes]) => {
      if (!Array.isArray(routes)) return;
      const iso = dmyToIso(dateKey);
      if (!iso || iso < startIso || iso > endIso) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }

      routes.forEach((r) => {
        totalRoutes += 1;
        const truckKey = String(r.patente || r.truck_plate || r.plate || r.camion || r.internal_number || '').trim().toUpperCase();
        const truckObj = fleetLookup.get(truckKey);
        const cRut = cleanRut(r.conductor_rut);
        const cName = cleanName(r.conductor_name || r.conductor);

        const isExt = Boolean(
          r.isExternal ||
          r.tipo_flota === 'Externa' ||
          r.tipo_dotacion === 'Externa' ||
          String(r.transportista || '').toUpperCase().includes('EXT') ||
          String(r.codigo_transportista || '').toUpperCase().includes('EXT') ||
          (truckObj && isVehicleExternal(truckObj)) ||
          (cRut && extStaffRutSet.has(cRut)) ||
          (cName && extStaffNameSet.has(cName))
        );
        if (isExt) {
          extRoutes += 1;
        }
      });
    });

    const externalDependencyPct = totalRoutes > 0 ? ((extRoutes / totalRoutes) * 100).toFixed(1) : '0.0';

    const effectiveCount = Math.max(0, totalRecords - counts.Licencia - counts.Vacaciones);
    const effectivePct = totalRecords > 0 ? ((effectiveCount / totalRecords) * 100).toFixed(1) : '0.0';

    return {
      ownActiveCount: ownStaff.length,
      effectiveCount,
      effectivePct,
      totalRecords,
      counts,
      absenteeismPct,
      byRole: Object.values(byRole).map((r) => {
        const trabajadoTotal = r.trabajado + r.disponible;
        const docEfectPct = trabajadoTotal > 0 ? ((r.ausencias / trabajadoTotal) * 100).toFixed(1) : '0.0';
        return {
          ...r,
          trabajadoTotal,
          docEfectPct
        };
      }),
      byWeekday,
      totalRoutes,
      extRoutes,
      externalDependencyPct
    };
  }, [staffList, fleetList, attendanceList, transmittedAssignments, startDate, endDate, includeSaturdays]);

  // ============================================================================
  // 3. INDICADORES DE CUMPLIMIENTO Y SERVICIO (ESTATUS DIARIO + HISTÓRICO RANGO)
  // ============================================================================
  const serviceMetrics = useMemo(() => {
    const filteredHist = (estatusHistList || []).filter((h) => {
      const iso = h?.fechaIso;
      if (!iso) return false;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return false;
      }
      return iso >= startDate && iso <= endDate;
    });

    const todayIso = getIsoDaysAgo(0);
    const snapshotsToUse = filteredHist.length > 0
      ? filteredHist.map((h) => ({
          iso: h?.fechaIso || null,
          rep1Rows: Array.isArray(h.rep1Matrix) ? h.rep1Matrix : [],
          flatRows: [],
          redespachosList: Array.isArray(h.redespachosList) ? h.redespachosList : [],
          codRechazoCounts: h.codRechazoCounts && typeof h.codRechazoCounts === 'object' ? h.codRechazoCounts : {},
          fechaLabel: h.fechaCorte || h.fechaIso
        }))
      : (() => {
          const pd = estatusSnapshot?.processedData;
          const snapIso = estatusSnapshot?.fechaIso || pd?.fechaIso || dmyToIso(estatusSnapshot?.fechaCorte || pd?.fechaCorteDmy);
          const inRange = Boolean(snapIso && snapIso >= startDate && snapIso <= endDate);
          const satOk = includeSaturdays || !snapIso || new Date(`${snapIso}T12:00:00`).getDay() !== 6;
          if (!pd || !inRange || !satOk) return [];

          const rep1Candidate = pd?.rep1?.matrix || pd?.rep1;
          const isPivotObj = pd && !Array.isArray(pd) && Array.isArray(rep1Candidate);
          return [{
            iso: snapIso || null,
            rep1Rows: isPivotObj ? rep1Candidate : [],
            flatRows: Array.isArray(pd) ? pd : [],
            redespachosList: pd && !Array.isArray(pd) && Array.isArray(pd.redespachosList) ? pd.redespachosList : [],
            codRechazoCounts: pd && !Array.isArray(pd) && pd.codRechazoCounts && typeof pd.codRechazoCounts === 'object' ? pd.codRechazoCounts : {},
            fechaLabel: estatusSnapshot?.fechaCorte || pd?.fechaCorteDmy || 'Sin corte cargado'
          }];
        })();

    const statusCounts = {
      ENTREGADO: 0,
      'EN EL PUNTO': 0,
      'EN RUTA': 0,
      CDC: 0,
      '2DA VUELTA': 0,
      REDESPACHO: 0,
      'NO SALIO': 0,
      'L. CERRADO': 0,
      RECHAZADO: 0,
      PARCIAL: 0,
      RETORNANDO: 0
    };

    const byAccount = {};
    let total = 0;
    const allRedespachos = [];
    const allFlatRows = [];
    const codRechazoMap = {};

    snapshotsToUse.forEach((snap) => {
      const isPastSnapshot = Boolean(snap.iso && snap.iso < todayIso);
      if (snap.redespachosList.length > 0) allRedespachos.push(...snap.redespachosList);
      if (snap.flatRows.length > 0) allFlatRows.push(...snap.flatRows);
      Object.entries(snap.codRechazoCounts || {}).forEach(([cod, cnt]) => {
        const cleanCod = String(cod || '').trim();
        if (!cleanCod) return;
        codRechazoMap[cleanCod] = (codRechazoMap[cleanCod] || 0) + Number(cnt || 0);
      });

      if (snap.rep1Rows.length > 0) {
        snap.rep1Rows.forEach((r) => {
          const cuenta = r.Cuenta || r.cuenta || 'MULTIRUTEO';
          if (String(cuenta).toLowerCase() === 'total general') return;

          const rowTotal = Number(r['Total general'] || 0);
          const ent = Number(r['ENTREGADO'] || 0);
          const enPunto = Number(r['EN EL PUNTO'] || 0);
          const enRuta = Number(r['EN RUTA'] || 0);
          const cdc = Number(r['CDC'] || 0);
          const segVuelta = Number(r['2DA VUELTA'] || 0);
          let redesp = Number(r['REDESPACHO'] || 0);
          Object.keys(r).forEach((k) => {
            if (k !== 'REDESPACHO' && String(k).toUpperCase().includes('REDESPACHO')) {
              redesp += Number(r[k] || 0);
            }
          });
          const noSalio = Number(r['NO SALIO'] || 0);
          const lCerrado = Number(r['L. CERRADO'] || 0);
          const rechazado = Number(r['RECHAZADO'] || 0);
          const parcial = Number(r['PARCIAL'] || 0);
          const retornando = Number(r['RETORNANDO'] || 0);
          const onTimeRow = ent + enPunto;
          const rawEnProceso = enRuta + cdc;
          const enProceso = isPastSnapshot ? 0 : rawEnProceso;
          const effectiveAccountTotal = isPastSnapshot ? Math.max(0, rowTotal - rawEnProceso) : rowTotal;

          total += rowTotal;
          statusCounts.ENTREGADO += ent;
          statusCounts['EN EL PUNTO'] += enPunto;
          statusCounts['EN RUTA'] += enRuta;
          statusCounts.CDC += cdc;
          statusCounts['2DA VUELTA'] += segVuelta;
          statusCounts.REDESPACHO += redesp;
          statusCounts['NO SALIO'] += noSalio;
          statusCounts['L. CERRADO'] += lCerrado;
          statusCounts.RECHAZADO += rechazado;
          statusCounts.PARCIAL += parcial;
          statusCounts.RETORNANDO += retornando;

          const neg = noSalio + lCerrado + rechazado + parcial + retornando;
          if (!byAccount[cuenta]) {
            byAccount[cuenta] = { cuenta, total: 0, entregado: 0, incidencias: 0, segundaVuelta: 0, enProceso: 0 };
          }
          byAccount[cuenta].total += effectiveAccountTotal;
          byAccount[cuenta].entregado += onTimeRow;
          byAccount[cuenta].incidencias += neg;
          byAccount[cuenta].segundaVuelta += segVuelta + redesp;
          byAccount[cuenta].enProceso += enProceso;
        });
      } else {
        total += snap.flatRows.length;
        snap.flatRows.forEach((r) => {
          const cuenta = r.Cuenta || r.cuenta || 'MULTIRUTEO';
          let estado = String(r.Estado || r.estado || '').trim().toUpperCase();
          if (estado === 'ENTREGADO F/H' || estado === 'ENTREGADO F / H' || estado === 'ENTREGADO FH' || estado === 'ENTREGADO F-H') {
            estado = 'ENTREGADO';
          }
          if (statusCounts[estado] !== undefined) statusCounts[estado] += 1;

          if (!byAccount[cuenta]) {
            byAccount[cuenta] = { cuenta, total: 0, entregado: 0, incidencias: 0, segundaVuelta: 0, enProceso: 0 };
          }
          if (isPastSnapshot && (estado === 'EN RUTA' || estado === 'CDC')) {
            return;
          }
          byAccount[cuenta].total += 1;
          if (estado === 'ENTREGADO' || estado === 'EN EL PUNTO') byAccount[cuenta].entregado += 1;
          if (estado === 'EN RUTA' || estado === 'CDC') byAccount[cuenta].enProceso += 1;
          if (['NO SALIO', 'L. CERRADO', 'RECHAZADO', 'PARCIAL', 'RETORNANDO'].includes(estado)) {
            byAccount[cuenta].incidencias += 1;
          }
          if (estado === '2DA VUELTA' || estado.includes('REDESPACHO')) {
            byAccount[cuenta].segundaVuelta += 1;
          }
        });
      }
    });

    const redespachosList = allRedespachos;
    const flatRows = allFlatRows;

    const criticalNormSet = new Set(
      (tiendasCriticas || []).map((t) => normalizeDestino(t.destino)).filter(Boolean)
    );
    const criticalIncidents = [];
    const destinoIncidentsMap = {};

    const registerDestIncident = (cuenta, ruta, destino, estado) => {
      const destClean = String(destino || '').trim();
      if (!destClean || destClean === '-') return;
      const key = `${normalizeDestino(destClean)}__${cuenta}`;
      if (!destinoIncidentsMap[key]) {
        destinoIncidentsMap[key] = { destino: destClean, cuenta, count: 0, ultimoEstado: estado };
      }
      destinoIncidentsMap[key].count += 1;
      destinoIncidentsMap[key].ultimoEstado = estado;

      const normDest = normalizeDestino(destClean);
      if (normDest && criticalNormSet.has(normDest)) {
        criticalIncidents.push({ cuenta, ruta, destino: destClean, estado });
      }
    };

    redespachosList.forEach((r) => {
      registerDestIncident(r.cuenta || 'MULTIRUTEO', r.ruta || '-', r.destino, r.estado || 'REDESPACHO');
    });

    flatRows.forEach((r) => {
      const estado = String(r.Estado || r.estado || '').trim().toUpperCase();
      if (['NO SALIO', 'L. CERRADO', 'RECHAZADO', 'PARCIAL', 'RETORNANDO', '2DA VUELTA'].includes(estado) || estado.includes('REDESPACHO')) {
        registerDestIncident(r.Cuenta || r.cuenta || 'MULTIRUTEO', r.Ruta || r.ruta || '-', r.Destino || r.destino, estado);
      }
    });

    const topIncidentDestinations = Object.values(destinoIncidentsMap)
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const onTimeCount = statusCounts.ENTREGADO + statusCounts['EN EL PUNTO'];
    const otifPct = total > 0 ? ((onTimeCount / total) * 100).toFixed(1) : '0.0';
    const negativeTotal = statusCounts['NO SALIO'] + statusCounts['L. CERRADO'] + statusCounts.RECHAZADO + statusCounts.PARCIAL + statusCounts.RETORNANDO;
    const negativePct = total > 0 ? ((negativeTotal / total) * 100).toFixed(1) : '0.0';

    const paretoCausales = [
      { label: 'L. CERRADO', count: statusCounts['L. CERRADO'] },
      { label: 'NO SALIO', count: statusCounts['NO SALIO'] },
      { label: 'RECHAZADO', count: statusCounts.RECHAZADO },
      { label: 'PARCIAL', count: statusCounts.PARCIAL },
      { label: 'RETORNANDO', count: statusCounts.RETORNANDO },
      { label: '2DA VUELTA / REDESPACHO', count: statusCounts['2DA VUELTA'] + statusCounts.REDESPACHO }
    ]
      .filter((c) => c.count > 0)
      .sort((a, b) => b.count - a.count);

    const paretoSum = paretoCausales.reduce((acc, c) => acc + c.count, 0);
    const paretoWithPct = paretoCausales.map((c) => ({
      ...c,
      pct: paretoSum > 0 ? ((c.count / paretoSum) * 100).toFixed(1) : '0.0'
    }));

    const codRechazoEntries = Object.entries(codRechazoMap)
      .filter(([, cnt]) => cnt > 0)
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
    const codRechazoSum = codRechazoEntries.reduce((acc, c) => acc + c.count, 0);
    const paretoCodRechazo = codRechazoEntries.map((c) => ({
      ...c,
      pct: codRechazoSum > 0 ? ((c.count / codRechazoSum) * 100).toFixed(1) : '0.0'
    }));

    // Contar rutas en 2da+ vuelta desde planificación (transmittedAssignments) en el rango y desglosar MULTIRUTEO si existe
    let planned2daVuelta = 0;
    const plannedClientCounts = {};
    Object.entries(transmittedAssignments || {}).forEach(([dateKey, routes]) => {
      if (!Array.isArray(routes)) return;
      const iso = dmyToIso(dateKey);
      if (!iso || iso < startDate || iso > endDate) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }
      routes.forEach((r) => {
        if (!r.ruta && !r.route && !r.patente && !r.camion) return;
        const rawVuelta = String(r.n_vuelta || r.vuelta || '1').trim();
        const matchVuelta = rawVuelta.match(/\d+/);
        const vueltaNum = matchVuelta ? parseInt(matchVuelta[0], 10) : 1;
        if (vueltaNum >= 2) planned2daVuelta += 1;

        const paradas = Array.isArray(r.paradas) ? r.paradas : [];
        if (paradas.length > 0) {
          paradas.forEach((p) => {
            const rawOp = inferirCuentaDesdeDestino(p?.destino) || getBriefingOperation(p) || getBriefingOperation(r) || p?.cliente || r?.cliente;
            if (!rawOp) return;
            const normOp = normalizarCuenta(rawOp, rawOp);
            const upper = String(normOp).toUpperCase();
            if (['OTROS', 'MULTIRUTEO', 'REDESPACHO', 'CENTRALIZADO'].includes(upper)) return;
            plannedClientCounts[normOp] = (plannedClientCounts[normOp] || 0) + 1;
          });
        } else {
          const rawOp = getBriefingOperation(r) || r?.cliente;
          if (!rawOp) return;
          const normOp = normalizarCuenta(rawOp, rawOp);
          const upper = String(normOp).toUpperCase();
          if (['OTROS', 'MULTIRUTEO', 'REDESPACHO', 'CENTRALIZADO'].includes(upper)) return;
          plannedClientCounts[normOp] = (plannedClientCounts[normOp] || 0) + 1;
        }
      });
    });

    const multiruteoKey = Object.keys(byAccount).find((k) => k.toUpperCase() === 'MULTIRUTEO');
    if (multiruteoKey && byAccount[multiruteoKey]?.total > 0) {
      const existingLower = new Set(Object.keys(byAccount).map((k) => k.toLowerCase()));
      const candidates = Object.entries(plannedClientCounts).filter(
        ([clientName, cnt]) => cnt > 0 && !existingLower.has(clientName.toLowerCase())
      );
      const totalCandWeight = candidates.reduce((acc, [, cnt]) => acc + cnt, 0);
      if (totalCandWeight > 0) {
        const multi = byAccount[multiruteoKey];
        candidates.forEach(([clientName, cnt]) => {
          const share = cnt / totalCandWeight;
          byAccount[clientName] = {
            cuenta: clientName,
            total: multi.total * share,
            entregado: multi.entregado * share,
            incidencias: multi.incidencias * share,
            segundaVuelta: multi.segundaVuelta * share,
            enProceso: multi.enProceso * share
          };
        });
        delete byAccount[multiruteoKey];
      }
    }

    const total2daVuelta = Math.max(planned2daVuelta, statusCounts['2DA VUELTA']);

    const accountList = Object.values(byAccount)
      .map((a) => ({
        ...a,
        otif: a.total > 0 ? ((a.entregado / a.total) * 100).toFixed(1) : '0.0',
        redespachoPct: a.total > 0 ? ((a.segundaVuelta / a.total) * 100).toFixed(1) : '0.0',
        enProcesoPct: a.total > 0 ? (((a.enProceso || 0) / a.total) * 100).toFixed(1) : '0.0',
        incidenciasPct: a.total > 0 ? ((a.incidencias / a.total) * 100).toFixed(1) : '0.0'
      }))
      .sort((a, b) => b.total - a.total);

    return {
      fechaCorte: filteredHist.length > 0
        ? `${filteredHist.length} día(s) (${startDate} → ${endDate})`
        : (snapshotsToUse.length > 0 ? snapshotsToUse[0].fechaLabel : `Sin datos guardados (${startDate} → ${endDate})`),
      hasHistoricalDays: filteredHist.length > 0,
      total,
      statusCounts,
      planned2daVuelta,
      total2daVuelta,
      onTimeCount,
      otifPct,
      negativeTotal,
      negativePct,
      paretoCausales: paretoWithPct,
      paretoCodRechazo,
      accountList,
      topIncidentDestinations,
      criticalIncidents: criticalIncidents.slice(0, 15)
    };
  }, [estatusHistList, estatusSnapshot, tiendasCriticas, transmittedAssignments, startDate, endDate, includeSaturdays]);

  // ============================================================================
  // 4. INDICADORES DE PLANIFICACIÓN Y PROCESOS INTERNOS
  // ============================================================================
  const processMetrics = useMemo(() => {
    const startIso = startDate;
    const endIso = endDate;

    const recentChanges = (changeHistoryList || []).filter((c) => {
      const iso = dmyToIso(c.fechaPlanificacion) || String(c.timestamp || c.fecha_registro || c.date || '').slice(0, 10);
      if (!iso || iso < startIso || iso > endIso) return false;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return false;
      }
      return true;
    });

    const fleetByKey = new Map();
    (fleetList || []).forEach((f) => {
      if (f.plate) {
        const p = String(f.plate).trim().toUpperCase();
        fleetByKey.set(p, f);
        fleetByKey.set(p.replace(/[^A-Z0-9]/g, ''), f);
      }
      if (f.internal_number) {
        const n = String(f.internal_number).trim().toUpperCase();
        fleetByKey.set(n, f);
      }
    });

    // Fechas planificadas disponibles ordenadas de más reciente a más antigua
    const dateKeys = Object.keys(transmittedAssignments || {}).filter((k) => Array.isArray(transmittedAssignments[k]));
    dateKeys.sort((a, b) => (dmyToIso(b) || '').localeCompare(dmyToIso(a) || ''));

    // Total de rutas planificadas en el rango para calcular % de cambios en planificación
    let totalPlannedRoutesInRange = 0;
    const rangeDateKeys = [];
    dateKeys.forEach((dk) => {
      const iso = dmyToIso(dk);
      if (!iso || iso < startIso || iso > endIso) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }
      rangeDateKeys.push(dk);
      totalPlannedRoutesInRange += (transmittedAssignments[dk] || []).length;
    });

    const changesPct = totalPlannedRoutesInRange > 0
      ? ((recentChanges.length / totalPlannedRoutesInRange) * 100).toFixed(1)
      : '0.0';

    // Última fecha planificada en el rango (o última disponible si no hay en rango)
    const latestDateKey = rangeDateKeys[0] || dateKeys[0] || null;
    const latestRoutes = latestDateKey ? transmittedAssignments[latestDateKey] : [];

    let coldRoutesCount = 0;
    let coldMismatchCount = 0;
    let rmRoutesCount = 0;
    const ambCounts = { C: 0, R: 0, S: 0 };

    const isColdValue = (val) => {
      if (!val) return false;
      const clean = String(val).trim().toLowerCase();
      return clean !== '' && clean !== 'no' && clean !== 'seco' && clean !== 'n/a' && clean !== '-';
    };

    (latestRoutes || []).forEach((r) => {
      const rawKey = String(r.patente || r.truck_plate || r.plate || r.camion || r.internal_number || r.vehiculo || '').trim().toUpperCase();
      const truck = fleetByKey.get(rawKey) || fleetByKey.get(rawKey.replace(/[^A-Z0-9]/g, ''));
      if (truck && !isVehicleRM(truck)) return;

      rmRoutesCount += 1;
      const routeAmbs = new Set();
      if (Array.isArray(r.ambientes) && r.ambientes.length > 0) {
        r.ambientes.forEach((a) => {
          const code = String(a || '').trim().toUpperCase();
          if (code) routeAmbs.add(code);
        });
      }
      if (Array.isArray(r.paradas) && r.paradas.length > 0) {
        r.paradas.forEach((p) => {
          const code = String(p?.ambiente || '').trim().toUpperCase();
          if (code) routeAmbs.add(code);
        });
      }
      if (routeAmbs.size === 0) {
        routeAmbs.add(String(r.ambiente || 'S').trim().toUpperCase() || 'S');
      }

      routeAmbs.forEach((amb) => {
        if (ambCounts[amb] !== undefined) ambCounts[amb] += 1;
      });

      if (routeAmbs.has('C') || routeAmbs.has('R')) {
        coldRoutesCount += 1;
        if (truck) {
          const hasFrio = isColdValue(truck.frio) || isColdValue(truck.type2);
          const washInfo = getCertExpirationInfo(truck.ultima_certificacion || truck.fecha_ultimo_lavado);
          if (!hasFrio || (washInfo.diffDays !== null && washInfo.diffDays < 0)) {
            coldMismatchCount += 1;
          }
        }
      }
    });

    // Demanda de m3 total y por cliente en el rango (solo rutas RM)
    const m3ByClient = {};
    let totalM3 = 0;
    const dayM3 = [];

    dateKeys.forEach((dk) => {
      const iso = dmyToIso(dk);
      if (!iso || iso < startIso || iso > endIso) return;
      if (!includeSaturdays) {
        const dObj = new Date(`${iso}T12:00:00`);
        if (!isNaN(dObj.getTime()) && dObj.getDay() === 6) return;
      }

      let daySum = 0;
      const dayClients = {};
      (transmittedAssignments[dk] || []).forEach((r) => {
        const key = String(r.patente || r.truck_plate || r.plate || r.camion || r.internal_number || '').trim().toUpperCase();
        const truck = fleetByKey.get(key);
        if (truck && !isVehicleRM(truck)) return;

        const paradas = Array.isArray(r.paradas) ? r.paradas : [];
        if (paradas.length > 0) {
          paradas.forEach((p) => {
            const vol = parseFloat(String(p.volumen ?? p.m3 ?? p.volumenM3 ?? 0).replace(',', '.')) || 0;
            if (vol <= 0) return;
            const client = getBriefingOperation(p) || getBriefingOperation(r) || p.cliente || r.cliente || 'Otros';
            m3ByClient[client] = (m3ByClient[client] || 0) + vol;
            dayClients[client] = (dayClients[client] || 0) + vol;
            totalM3 += vol;
            daySum += vol;
          });
        } else {
          const vol = parseFloat(String(r.volumen ?? r.m3 ?? r.volumenM3 ?? 0).replace(',', '.')) || 0;
          if (vol <= 0) return;
          const client = getBriefingOperation(r) || r.cliente || 'Otros';
          m3ByClient[client] = (m3ByClient[client] || 0) + vol;
          dayClients[client] = (dayClients[client] || 0) + vol;
          totalM3 += vol;
          daySum += vol;
        }
      });
      if (daySum > 0) {
        dayM3.push({ iso, m3: Number(daySum.toFixed(1)), dayClients });
      }
    });

    dayM3.sort((a, b) => a.iso.localeCompare(b.iso));
    const mid = Math.floor(dayM3.length / 2);
    const firstHalfDays = dayM3.slice(0, mid);
    const secondHalfDays = dayM3.slice(mid);

    const firstHalfAvg = firstHalfDays.length > 0 ? firstHalfDays.reduce((a, d) => a + d.m3, 0) / firstHalfDays.length : 0;
    const secondHalfAvg = secondHalfDays.length > 0 ? secondHalfDays.reduce((a, d) => a + d.m3, 0) / secondHalfDays.length : 0;
    const m3TrendPct = firstHalfAvg > 0 ? (((secondHalfAvg - firstHalfAvg) / firstHalfAvg) * 100).toFixed(1) : '0.0';

    const clientGrowthMap = {};
    firstHalfDays.forEach((d) => {
      Object.entries(d.dayClients).forEach(([c, v]) => {
        if (!clientGrowthMap[c]) clientGrowthMap[c] = { first: 0, second: 0 };
        clientGrowthMap[c].first += v;
      });
    });
    secondHalfDays.forEach((d) => {
      Object.entries(d.dayClients).forEach(([c, v]) => {
        if (!clientGrowthMap[c]) clientGrowthMap[c] = { first: 0, second: 0 };
        clientGrowthMap[c].second += v;
      });
    });

    const clientGrowthList = Object.entries(clientGrowthMap)
      .map(([client, vals]) => {
        const avg1 = firstHalfDays.length > 0 ? vals.first / firstHalfDays.length : 0;
        const avg2 = secondHalfDays.length > 0 ? vals.second / secondHalfDays.length : 0;
        const deltaM3 = Number((vals.second - vals.first).toFixed(1));
        const growthPct = avg1 > 0 ? (((avg2 - avg1) / avg1) * 100).toFixed(1) : (avg2 > 0 ? '100.0' : '0.0');
        return { client, growthPct: Number(growthPct), deltaM3, total: Number((vals.first + vals.second).toFixed(1)) };
      })
      .filter((c) => c.growthPct > 0 || c.deltaM3 > 0)
      .sort((a, b) => b.growthPct - a.growthPct)
      .slice(0, 6);

    const m3ClientList = Object.entries(m3ByClient)
      .map(([client, m3]) => ({
        client,
        m3: Number(m3.toFixed(1)),
        pct: totalM3 > 0 ? ((m3 / totalM3) * 100).toFixed(1) : '0.0'
      }))
      .sort((a, b) => b.m3 - a.m3);

    return {
      recentChangesCount: recentChanges.length,
      totalPlannedRoutesInRange,
      changesPct,
      latestDateKey: latestDateKey || 'Sin planificación',
      latestRoutesCount: rmRoutesCount,
      ambCounts,
      coldRoutesCount,
      coldMismatchCount,
      totalM3: Number(totalM3.toFixed(1)),
      m3TrendPct,
      dayM3,
      clientGrowthList,
      m3ClientList
    };
  }, [changeHistoryList, transmittedAssignments, fleetList, startDate, endDate, includeSaturdays]);

  const handleExportExcel = () => {
    try {
      const wb = XLSX.utils.book_new();

      const summaryRows = [
        { Categoría: 'Flota', Indicador: 'Disponibilidad Flota Propia (%)', Valor: `${fleetMetrics.availabilityPct}%` },
        { Categoría: 'Flota', Indicador: 'Camiones En Taller', Valor: fleetMetrics.inTallerCount },
        { Categoría: 'Flota', Indicador: 'Promedio Días en Taller', Valor: fleetMetrics.avgTallerDays },
        { Categoría: 'Flota', Indicador: 'Documentos Vencidos', Valor: fleetMetrics.expiredDocs },
        { Categoría: 'Flota', Indicador: 'Documentos por Vencer (0-15d)', Valor: fleetMetrics.expiring15 },
        { Categoría: 'Flota', Indicador: 'Lavados/Certificaciones Vencidas', Valor: fleetMetrics.washExpired },
        { Categoría: 'Flota', Indicador: 'Camiones sin Lavado', Valor: fleetMetrics.unwashedTrucks.length },
        { Categoría: 'Dotación', Indicador: `Ausentismo + Licencias (${windowDays}d)`, Valor: `${staffMetrics.absenteeismPct}%` },
        { Categoría: 'Dotación', Indicador: `Dependencia Rutas Externas (${windowDays}d)`, Valor: `${staffMetrics.externalDependencyPct}%` },
        { Categoría: 'Dotación', Indicador: 'Días con Disponible + Externo simultáneo', Valor: staffMetrics.daysWithAvailableAndExternal },
        { Categoría: 'Servicio', Indicador: 'ON TIME (Estatus Diario)', Valor: `${serviceMetrics.otifPct}%` },
        { Categoría: 'Servicio', Indicador: 'No entregado (%)', Valor: `${serviceMetrics.negativePct}%` },
        { Categoría: 'Servicio', Indicador: '2da Vuelta', Valor: serviceMetrics.total2daVuelta },
        { Categoría: 'Procesos', Indicador: `Cambios en Planificación (${windowDays}d)`, Valor: `${processMetrics.changesPct}%` },
        { Categoría: 'Procesos', Indicador: 'Alertas Cadena de Frío / Lavado', Valor: processMetrics.coldMismatchCount }
      ];

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Resumen KPIs');
      if (serviceMetrics.accountList.length > 0) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(serviceMetrics.accountList), 'ON TIME por Cuenta');
      }
      if (fleetMetrics.docAlerts.length > 0) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(fleetMetrics.docAlerts), 'Alertas Documentos');
      }
      if (fleetMetrics.unwashedTrucks.length > 0) {
        XLSX.utils.book_append_sheet(
          wb,
          XLSX.utils.json_to_sheet(
            fleetMetrics.unwashedTrucks.map((t) => ({
              Código: t.code,
              Patente: t.plate,
              'Tipo de vehículo': t.vehicleType,
              Operación: t.operation,
              Estado: t.inTaller ? 'En Taller' : 'Sin lavado'
            }))
          ),
          'Camiones sin lavado'
        );
      }

      XLSX.writeFile(wb, `Indicadores_Gestion_${getIsoDaysAgo(0)}.xlsx`);
      toast.success('Reporte de indicadores exportado a Excel.');
    } catch (err) {
      toast.error('Error al exportar: ' + err.message);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-600 text-white">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight">Centro de Indicadores de Gestión</h1>
              <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                <Zap className="w-3.5 h-3.5 text-emerald-600" />
                Mostrando: <strong className="text-slate-700">{startDate}</strong> → <strong className="text-slate-700">{endDate}</strong> ({windowDays} {windowDays === 1 ? 'día' : 'días'}{!includeSaturdays ? ', sin sábados' : ''})
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
            {WINDOW_OPTIONS.map((opt) => {
              const isActive = opt.isYesterday
                ? startDate === getIsoDaysAgo(1) && endDate === getIsoDaysAgo(1)
                : !((startDate === getIsoDaysAgo(1) && endDate === getIsoDaysAgo(1))) && windowDays === opt.value;
              return (
                <button
                  key={opt.label}
                  onClick={() => handlePresetOption(opt)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-white text-blue-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-xl text-xs">
            <span className="font-semibold text-slate-500">Rango (máx 31d):</span>
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => handleApplyCustomRange(e.target.value, endDate)}
              className="bg-transparent font-bold text-slate-700 focus:outline-none"
            />
            <span className="text-slate-400">→</span>
            <input
              type="date"
              value={endDate}
              min={startDate}
              max={getIsoDaysAgo(0)}
              onChange={(e) => handleApplyCustomRange(startDate, e.target.value)}
              className="bg-transparent font-bold text-slate-700 focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeSaturdays}
              onChange={(e) => setIncludeSaturdays(e.target.checked)}
              className="accent-blue-600 rounded cursor-pointer"
            />
            Incluir Sábados
          </label>

          <Button
            variant="outline"
            onClick={() => loadWindowData(startDate, endDate, true)}
            disabled={isRefreshing}
            className="text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            Actualizar
          </Button>

          <Button onClick={handleExportExcel} className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white">
            <Download className="w-3.5 h-3.5 mr-1.5" />
            Exportar Excel
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                active
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: FLOTA Y CONTINUIDAD */}
      {activeTab === 'flota' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard
              title="Disponibilidad Flota Propia"
              value={`${fleetMetrics.availabilityPct}%`}
              subtitle={`${fleetMetrics.operationalOwn} operativos de ${fleetMetrics.ownCount} propios (+${fleetMetrics.extCount} ext.)`}
              tone={Number(fleetMetrics.availabilityPct) >= 85 ? 'emerald' : 'amber'}
              icon={Truck}
            />
            <KpiCard
              title="Unidades en Taller"
              value={fleetMetrics.inTallerCount}
              subtitle={`Promedio estadía: ${fleetMetrics.avgTallerDays} días`}
              tone={fleetMetrics.inTallerCount > 0 ? 'amber' : 'emerald'}
              icon={Wrench}
            />
            <KpiCard
              title="Riesgo Documental (≤ 15d)"
              value={fleetMetrics.expiredDocs + fleetMetrics.expiring15}
              subtitle={`${fleetMetrics.expiredDocs} vencidos · ${fleetMetrics.expiring15} (0-15d) · ${fleetMetrics.expiring30} (16-30d)`}
              tone={fleetMetrics.expiredDocs > 0 ? 'rose' : 'blue'}
              icon={FileWarning}
            />
            <KpiCard
              title="Certificación Lavados"
              value={`${fleetMetrics.washExpired} venc.`}
              subtitle={`${fleetMetrics.washValid} al día · ${fleetMetrics.washExpiring7} por vencer (≤7d) · ${fleetMetrics.washMissing} s/reg`}
              tone={fleetMetrics.washExpired > 0 ? 'rose' : 'emerald'}
              icon={ShieldCheck}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <h3 className="text-sm font-black text-slate-800 mb-3 flex items-center gap-2">
                <Wrench className="w-4 h-4 text-amber-600" />
                Top Unidades con Mayor Estadía en Taller
              </h3>
              {fleetMetrics.tallerDetails.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No hay unidades propias registradas en taller.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500 text-left">
                        <th className="py-2 font-bold">Código</th>
                        <th className="py-2 font-bold">Tipo de vehículo</th>
                        <th className="py-2 font-bold text-right">Días</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {fleetMetrics.tallerDetails.map((t) => (
                        <tr key={`${t.code}-${t.plate}`}>
                          <td className="py-2 font-bold text-slate-800">{t.code}</td>
                          <td className="py-2 text-slate-600">{t.vehicleType}</td>
                          <td className="py-2 text-right font-black text-amber-700">{t.days} d</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <h3 className="text-sm font-black text-slate-800 mb-3 flex items-center gap-2">
                <FileWarning className="w-4 h-4 text-rose-600" />
                Próximos Vencimientos Documentales (≤ 30 días)
              </h3>
              {fleetMetrics.docAlerts.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">Sin vencimientos documentales en los próximos 30 días.</p>
              ) : (
                <div className="overflow-x-auto max-h-72">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500 text-left">
                        <th className="py-2 font-bold">Código</th>
                        <th className="py-2 font-bold">Documento</th>
                        <th className="py-2 font-bold">Estado</th>
                        <th className="py-2 font-bold text-right">Días</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {fleetMetrics.docAlerts.map((d, idx) => (
                        <tr key={`${d.code}-${d.doc}-${idx}`}>
                          <td className="py-2 font-bold text-slate-800">{d.code}</td>
                          <td className="py-2 text-slate-600">{d.doc}</td>
                          <td className="py-2">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              d.days < 0 ? 'bg-rose-100 text-rose-700' : d.days <= 15 ? 'bg-amber-100 text-amber-700' : 'bg-yellow-100 text-yellow-700'
                            }`}>
                              {d.status}
                            </span>
                          </td>
                          <td className="py-2 text-right font-bold">{d.days} d</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-black text-slate-800 flex items-center gap-2">
                <Droplets className="w-4 h-4 text-rose-600" />
                Camiones sin lavado
              </h3>
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                fleetMetrics.unwashedTrucks.length > 0
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-emerald-100 text-emerald-700'
              }`}>
                {fleetMetrics.unwashedTrucks.length} {fleetMetrics.unwashedTrucks.length === 1 ? 'camión' : 'camiones'}
              </span>
            </div>
            {fleetMetrics.unwashedTrucks.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                Todos los camiones de la flota propia cuentan con registro de lavado en Certificación de lavado.
              </p>
            ) : (
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white">
                    <tr className="border-b border-slate-100 text-slate-500 text-left">
                      <th className="py-2 font-bold">Código</th>
                      <th className="py-2 font-bold">Patente</th>
                      <th className="py-2 font-bold">Tipo de vehículo</th>
                      <th className="py-2 font-bold">Operación</th>
                      <th className="py-2 font-bold text-right">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {fleetMetrics.unwashedTrucks.map((t) => (
                      <tr key={`${t.code}-${t.plate}`}>
                        <td className="py-2 font-bold text-slate-800">{t.code}</td>
                        <td className="py-2 font-mono text-slate-600">{t.plate}</td>
                        <td className="py-2 text-slate-600">{t.vehicleType}</td>
                        <td className="py-2 text-slate-600">{t.operation}</td>
                        <td className="py-2 text-right">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            t.inTaller
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-700'
                          }`}>
                            {t.inTaller ? 'En Taller · Sin lavado' : 'Sin lavado'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DOTACIÓN Y COBERTURA */}
      {activeTab === 'dotacion' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <KpiCard
              title={`Ausentismo + Licencias (${windowDays}d)`}
              value={`${staffMetrics.absenteeismPct}%`}
              subtitle={`${staffMetrics.counts.Ausente} ausentes · ${staffMetrics.counts.Licencia} licencias`}
              tone={Number(staffMetrics.absenteeismPct) > 8 ? 'rose' : 'blue'}
              icon={Users}
            />
            <KpiCard
              title="Utilización de Externos"
              value={`${staffMetrics.externalDependencyPct}%`}
              subtitle={`${staffMetrics.extRoutes} rutas externas de ${staffMetrics.totalRoutes} en ventana`}
              tone={Number(staffMetrics.externalDependencyPct) > 25 ? 'amber' : 'emerald'}
              icon={TrendingUp}
            />
            <KpiCard
              title="Dotación Efectiva"
              value={`${staffMetrics.effectivePct}%`}
              subtitle={`Sin licencia ni vacaciones (${staffMetrics.effectiveCount}/${staffMetrics.totalRecords} reg.)`}
              tone={Number(staffMetrics.effectivePct) >= 85 ? 'emerald' : 'amber'}
              icon={Calendar}
            />
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <h3 className="text-sm font-black text-slate-800 mb-3">Ausentismo por Rol y Día de la Semana</h3>
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-500 text-left">
                      <th className="py-1.5 font-bold">Rol</th>
                      <th className="py-1.5 font-bold text-right">Trabajado</th>
                      <th className="py-1.5 font-bold text-right">Ausente</th>
                      <th className="py-1.5 font-bold text-right">Doc efect.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staffMetrics.byRole.map((r) => (
                      <tr key={r.role}>
                        <td className="py-2 font-bold text-slate-800">{r.role}</td>
                        <td className="py-2 text-right text-emerald-700 font-semibold">{r.trabajadoTotal}</td>
                        <td className="py-2 text-right text-rose-700 font-semibold">{r.ausencias}</td>
                        <td className="py-2 text-right text-slate-900 font-bold">{r.docEfectPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-3">
                <div>
                  <p className="text-[11px] font-bold text-slate-500 uppercase mb-2">Ausencias por Día</p>
                  <div className="grid grid-cols-7 gap-1.5 text-center">
                    {staffMetrics.byWeekday.map((wd) => (
                      <div key={`aus-${wd.day}`} className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                        <p className="text-[10px] font-bold text-slate-500">{wd.day}</p>
                        <p className="text-sm font-black text-rose-600 mt-0.5">{wd.ausencia}</p>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-[11px] font-bold text-slate-500 uppercase mb-2">Licencias por Día</p>
                  <div className="grid grid-cols-7 gap-1.5 text-center">
                    {staffMetrics.byWeekday.map((wd) => (
                      <div key={`lic-${wd.day}`} className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                        <p className="text-[10px] font-bold text-slate-500">{wd.day}</p>
                        <p className="text-sm font-black text-amber-600 mt-0.5">{wd.licencia}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: CUMPLIMIENTO Y SERVICIO */}
      {activeTab === 'servicio' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard
              title="ON TIME"
              value={`${serviceMetrics.otifPct}%`}
              subtitle={`Corte: ${serviceMetrics.fechaCorte} (${serviceMetrics.onTimeCount}/${serviceMetrics.total})`}
              tone={Number(serviceMetrics.otifPct) >= 90 ? 'emerald' : 'amber'}
              icon={CheckCircle2}
            />
            <KpiCard
              title="No entregado"
              value={`${serviceMetrics.negativePct}%`}
              subtitle={`No salió: ${serviceMetrics.statusCounts['NO SALIO']} · Cerrado: ${serviceMetrics.statusCounts['L. CERRADO']} · Rech: ${serviceMetrics.statusCounts.RECHAZADO}`}
              tone={serviceMetrics.negativeTotal > 0 ? 'rose' : 'emerald'}
              icon={AlertTriangle}
            />
            <KpiCard
              title="2da Vuelta"
              value={serviceMetrics.total2daVuelta}
              subtitle={`Planificadas (2da+ vuelta): ${serviceMetrics.planned2daVuelta} · En ruta: ${serviceMetrics.statusCounts['EN RUTA']} · Parcial: ${serviceMetrics.statusCounts.PARCIAL}`}
              tone={serviceMetrics.total2daVuelta > 0 ? 'amber' : 'emerald'}
              icon={Clock}
            />
            <KpiCard
              title="Tiendas Críticas con Incidencia"
              value={serviceMetrics.criticalIncidents.length}
              subtitle={`Monitoreadas: ${(tiendasCriticas || []).length} tiendas`}
              tone={serviceMetrics.criticalIncidents.length > 0 ? 'rose' : 'emerald'}
              icon={BarChart3}
            />
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-5">
            <div>
              <h3 className="text-sm font-black text-slate-800 mb-3">Pareto de Causales de No Entrega / 2da Vuelta (Estatus Diario)</h3>
              {serviceMetrics.paretoCausales.length === 0 ? (
                <p className="text-xs text-slate-500 py-3 text-center">Sin incidencias ni 2da vuelta registradas en el corte actual.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {serviceMetrics.paretoCausales.map((p) => (
                    <div key={p.label} className="space-y-1 text-xs">
                      <div className="flex justify-between font-semibold">
                        <span className="text-slate-700">{p.label}</span>
                        <span className="text-slate-900 font-bold">{p.count} ({p.pct}%)</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-500 rounded-full" style={{ width: `${p.pct}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100">
              <p className="text-[11px] font-bold text-slate-500 uppercase mb-3">Detalle por Cod. Rechazo</p>
              {serviceMetrics.paretoCodRechazo.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">
                  Sin códigos de rechazo registrados en los cortes cargados (asegúrate de volver a subir el Excel en Estatus Diario si la columna &quot;Cod. Rechazo&quot; tiene datos).
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {serviceMetrics.paretoCodRechazo.map((p) => (
                    <div key={p.label} className="space-y-1 text-xs">
                      <div className="flex justify-between font-semibold">
                        <span className="text-slate-700 truncate pr-2" title={p.label}>{p.label}</span>
                        <span className="text-slate-900 font-bold shrink-0">{p.count} ({p.pct}%)</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-amber-500 rounded-full" style={{ width: `${p.pct}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <h3 className="text-sm font-black text-slate-800 mb-3">Cumplimiento ON TIME por Cuenta</h3>
              {serviceMetrics.accountList.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No hay datos cargados en Estatus Diario.</p>
              ) : (
                <div className="overflow-x-auto max-h-80">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500 text-left">
                        <th className="py-2 font-bold">Cuenta</th>
                        <th className="py-2 font-bold text-right">Total</th>
                        <th className="py-2 font-bold text-right">Entregado</th>
                        <th className="py-2 font-bold text-right">No entregado</th>
                        <th className="py-2 font-bold text-right">ON TIME</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {serviceMetrics.accountList.map((a) => (
                        <tr key={a.cuenta}>
                          <td className="py-2 font-bold text-slate-800">{a.cuenta}</td>
                          <td className="py-2 text-right">{a.total}</td>
                          <td className="py-2 text-right text-emerald-700 font-semibold">{a.entregado}</td>
                          <td className="py-2 text-right text-rose-600 font-semibold">{a.incidencias}</td>
                          <td className="py-2 text-right font-black text-slate-900">{a.otif}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <h3 className="text-sm font-black text-slate-800 mb-3">Destinos con Mayor Incidencia de Entrega</h3>
              {serviceMetrics.topIncidentDestinations.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">Sin incidencias por destino registradas en el corte actual.</p>
              ) : (
                <div className="overflow-x-auto max-h-80">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500 text-left">
                        <th className="py-2 font-bold">Destino</th>
                        <th className="py-2 font-bold">Cuenta</th>
                        <th className="py-2 font-bold">Últ. Estado</th>
                        <th className="py-2 font-bold text-right">Incidencias</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {serviceMetrics.topIncidentDestinations.map((d, idx) => (
                        <tr key={`${d.destino}-${idx}`}>
                          <td className="py-2 font-bold text-slate-800">{d.destino}</td>
                          <td className="py-2 text-slate-600">{d.cuenta}</td>
                          <td className="py-2">
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold text-[10px]">
                              {d.ultimoEstado}
                            </span>
                          </td>
                          <td className="py-2 text-right font-black text-rose-700">{d.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: PLANIFICACIÓN Y PROCESOS */}
      {activeTab === 'procesos' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <KpiCard
              title={`Cambios en Planificación (${windowDays}d)`}
              value={`${processMetrics.changesPct}%`}
              subtitle={`${processMetrics.recentChangesCount} modif. de ${processMetrics.totalPlannedRoutesInRange} rutas planificadas`}
              tone={Number(processMetrics.changesPct) > 15 ? 'amber' : 'blue'}
              icon={Layers}
            />
            <KpiCard
              title="Alertas Frío / Lavado Vencido"
              value={processMetrics.coldMismatchCount}
              subtitle={`Evaluado sobre corte ${processMetrics.latestDateKey} (${processMetrics.coldRoutesCount} rutas frío RM)`}
              tone={processMetrics.coldMismatchCount > 0 ? 'rose' : 'emerald'}
              icon={AlertTriangle}
            />
            <KpiCard
              title={`Demanda Total m³ (${windowDays}d)`}
              value={`${processMetrics.totalM3} m³`}
              subtitle={`Variación ventana: ${Number(processMetrics.m3TrendPct) >= 0 ? '+' : ''}${processMetrics.m3TrendPct}%`}
              tone="emerald"
              icon={TrendingUp}
            />
          </div>

          <div className="grid grid-cols-1 gap-5">
            {/* Gráfico 1: Barras Combinadas (Apiladas al 100%) por Cliente - Tamaño Grande */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-sm font-black text-slate-800">
                  Rutas por Cliente (% Entregado + Redespacho{serviceMetrics.accountList.some((a) => Number(a.enProcesoPct || 0) > 0) ? ' + En Ruta/Inc.' : ' + Incidencias'})
                </h3>
                <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
                  <span className="flex items-center gap-1.5 text-emerald-700"><span className="w-3 h-3 rounded-xs bg-emerald-500 inline-block" /> Entregado</span>
                  <span className="flex items-center gap-1.5 text-amber-700"><span className="w-3 h-3 rounded-xs bg-amber-500 inline-block" /> Redespacho</span>
                  {serviceMetrics.accountList.some((a) => Number(a.enProcesoPct || 0) > 0) && (
                    <span className="flex items-center gap-1.5 text-slate-600"><span className="w-3 h-3 rounded-xs bg-slate-300 inline-block" /> En Ruta / CDC</span>
                  )}
                  <span className="flex items-center gap-1.5 text-rose-700"><span className="w-3 h-3 rounded-xs bg-rose-500 inline-block" /> Incidencias</span>
                </div>
              </div>
              {serviceMetrics.accountList.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">
                  No hay datos de Estatus Diario guardados para el rango {startDate} → {endDate}. Carga el Excel de esos días en Estatus Diario para ver su gráfico.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <svg viewBox="0 0 820 270" className="w-full h-72 min-w-[600px]">
                    {[0, 25, 50, 75, 100].map((tick) => {
                      const y = 220 - (tick * 1.85);
                      return (
                        <g key={tick}>
                          <line x1="42" y1={y} x2="805" y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                          <text x="35" y={y + 4} textAnchor="end" fontSize="11" fill="#64748b">{tick}%</text>
                        </g>
                      );
                    })}
                    {serviceMetrics.accountList.slice(0, 15).map((a, idx, arr) => {
                      const colW = 750 / Math.max(arr.length, 1);
                      const barW = Math.min(44, colW * 0.55);
                      const xCenter = 55 + idx * colW + colW / 2;
                      const x = xCenter - barW / 2;
                      const entPct = Math.min(100, Number(a.otif));
                      const redPct = Math.min(100 - entPct, Number(a.redespachoPct));
                      const procPct = Math.min(100 - entPct - redPct, Number(a.enProcesoPct || 0));
                      const incPct = Math.max(0, 100 - entPct - redPct - procPct);

                      const entH = entPct * 1.85;
                      const redH = redPct * 1.85;
                      const procH = procPct * 1.85;
                      const incH = incPct * 1.85;

                      const yEnt = 220 - entH;
                      const yRed = yEnt - redH;
                      const yProc = yRed - procH;
                      const yInc = yProc - incH;

                      return (
                        <g key={a.cuenta}>
                          {entH > 0 && <rect x={x} y={yEnt} width={barW} height={entH} fill="#10b981" />}
                          {Math.round(entPct) > 0 && entH >= 16 && (
                            <text x={xCenter} y={yEnt + entH / 2 + 4} textAnchor="middle" fontSize="10" fontWeight="bold" fill="#ffffff">
                              {Math.round(entPct)}%
                            </text>
                          )}
                          {redH > 0 && <rect x={x} y={yRed} width={barW} height={redH} fill="#f59e0b" />}
                          {Math.round(Number(a.redespachoPct)) > 0 && redH >= 14 && (
                            <text x={xCenter} y={yRed + redH / 2 + 4} textAnchor="middle" fontSize="9" fontWeight="bold" fill="#ffffff">
                              {Math.round(Number(a.redespachoPct))}%
                            </text>
                          )}
                          {procH > 0 && <rect x={x} y={yProc} width={barW} height={procH} fill="#cbd5e1" />}
                          {Math.round(procPct) > 0 && procH >= 16 && (
                            <text x={xCenter} y={yProc + procH / 2 + 4} textAnchor="middle" fontSize="9" fontWeight="bold" fill="#334155">
                              {Math.round(procPct)}%
                            </text>
                          )}
                          {incH > 0 && <rect x={x} y={yInc} width={barW} height={incH} fill="#ef4444" />}
                          {Math.round(incPct) > 0 && incH >= 14 && (
                            <text x={xCenter} y={yInc + incH / 2 + 4} textAnchor="middle" fontSize="9" fontWeight="bold" fill="#ffffff">
                              {Math.round(incPct)}%
                            </text>
                          )}
                          <text x={xCenter} y="242" textAnchor="middle" fontSize="11" fontWeight="bold" fill="#334155">
                            {String(a.cuenta).slice(0, 11)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              )}
            </div>

            {/* Gráfico 2: Demanda m3 con valores arriba de cada barra, línea de tendencia y clientes con mayor crecimiento */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-black text-slate-800">Demanda m³ y Línea de Tendencia</h3>
                <span className={`px-2.5 py-1 rounded-full text-xs font-black ${
                  Number(processMetrics.m3TrendPct) >= 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                }`}>
                  {Number(processMetrics.m3TrendPct) >= 0 ? '↗ +' : '↘ '}{processMetrics.m3TrendPct}% tendencia
                </span>
              </div>
              {processMetrics.dayM3.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">Sin datos de volumen (m³) en la ventana seleccionada.</p>
              ) : (
                <div className="space-y-4">
                  <div className="overflow-x-auto">
                    <svg viewBox="0 0 820 225" className="w-full h-60 min-w-[600px]">
                      {(() => {
                        const slice = processMetrics.dayM3.slice(-15);
                        const maxM3 = Math.max(...slice.map((d) => d.m3), 1);
                        const step = 760 / Math.max(slice.length, 1);
                        const points = slice.map((d, i) => {
                          const barH = Math.max(8, (d.m3 / maxM3) * 150);
                          const xCenter = 30 + i * step + step / 2;
                          const yTop = 185 - barH;
                          return { xCenter, yTop, barH, d };
                        });
                        const trendColor = Number(processMetrics.m3TrendPct) >= 0 ? '#10b981' : '#ef4444';
                        const polylinePts = points.map((p) => `${p.xCenter},${p.yTop}`).join(' ');

                        return (
                          <g>
                            <line x1="25" y1="185" x2="795" y2="185" stroke="#cbd5e1" />
                            {points.map((p) => {
                              const w = Math.min(38, Math.max(16, step - 14));
                              const x = p.xCenter - w / 2;
                              return (
                                <g key={p.d.iso}>
                                  <rect x={x} y={p.yTop} width={w} height={p.barH} rx="4" fill="#2563eb" fillOpacity="0.85" />
                                  {Math.round(p.d.m3) > 0 && (
                                    <text x={p.xCenter} y={p.yTop - 7} textAnchor="middle" fontSize="11" fontWeight="bold" fill="#1e3a8a">
                                      {Math.round(p.d.m3)} m³
                                    </text>
                                  )}
                                  <text x={p.xCenter} y="205" textAnchor="middle" fontSize="11" fontWeight="semibold" fill="#64748b">
                                    {p.d.iso.slice(8, 10)}/{p.d.iso.slice(5, 7)}
                                  </text>
                                </g>
                              );
                            })}
                            {points.length > 1 && (
                              <polyline
                                fill="none"
                                stroke={trendColor}
                                strokeWidth="3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                points={polylinePts}
                              />
                            )}
                            {points.map((p) => (
                              <circle key={`dot-${p.d.iso}`} cx={p.xCenter} cy={p.yTop} r="4" fill={trendColor} stroke="#ffffff" strokeWidth="1.5" />
                            ))}
                          </g>
                        );
                      })()}
                    </svg>
                  </div>

                  <div className="pt-2 border-t border-slate-100">
                    <p className="text-[11px] font-bold text-slate-500 uppercase mb-2">Clientes con Mayor Crecimiento en m³</p>
                    {processMetrics.clientGrowthList.length === 0 ? (
                      <p className="text-xs text-slate-400">Se requieren al menos 2 días en el rango para calcular crecimiento.</p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {processMetrics.clientGrowthList.map((c) => (
                          <div key={c.client} className="flex items-center justify-between bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5 text-xs">
                            <span className="font-bold text-slate-800 truncate">{c.client}</span>
                            <span className="font-black text-emerald-700 shrink-0">
                              +{c.growthPct}% ({c.deltaM3 >= 0 ? '+' : ''}{c.deltaM3} m³)
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
            <h3 className="text-sm font-black text-slate-800 mb-2">Resumen del Último Corte Planificado ({processMetrics.latestDateKey} · RM)</h3>
            <p className="text-xs text-slate-600">
              Total de rutas en el corte: <strong>{processMetrics.latestRoutesCount}</strong> — Distribución por ambiente:{' '}
              <span className="font-bold text-sky-700">Congelado (C): {processMetrics.ambCounts.C}</span>,{' '}
              <span className="font-bold text-amber-700">Refrigerado (R): {processMetrics.ambCounts.R}</span>,{' '}
              <span className="font-bold text-emerald-700">Seco (S): {processMetrics.ambCounts.S}</span>.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
