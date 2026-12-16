import React, { useState, useMemo, useRef, useEffect } from 'react';
import * as XLSX from 'xlsx';
import { toBlob, toPng } from 'html-to-image';
import { 
  FileSpreadsheet, UploadCloud, Calendar, Download, RefreshCw, 
  CheckCircle2, AlertTriangle, Building2, Fuel, TrendingUp, Layers, 
  Search, Copy, Check, Info, FileText, ArrowUpRight, BarChart3,
  Truck, ShieldCheck, XCircle, X, Eye, Clock, LayoutDashboard,
  Camera, Image as ImageIcon, Trash2
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/Button';
import { usePlanningStore, normalizeDate, computeDispMetricsSummary, getUncoveredRouteKey } from '../store/planningStore';
import { useStaffStore } from '../store/staffStore';
import { useTiendasCriticasStore, normalizeDestino } from '../store/tiendasCriticasStore';
import { useAuthStore } from '../store/authStore';
import { supabase } from '../lib/supabase';
import DriveTimeMachineButton from './DriveTimeMachineButton';
import { mergeAndUploadDayToDrive } from '../lib/googleDriveArchive';
import { getBriefingOperation } from './Briefing';

// Hojas oficiales a procesar
export const HOJAS_OBJETIVO = [
  'Oxxo', 'Subway', 'Cantabria', 'Newrest', 'Juan Valdez',
  'Keyfoods', 'El Golfo', 'Petrolera', 'Carls jr', 'Streat Burguer', 'Sbarro',
  'MULTIRUTEO'
];

const CUENTAS_CANONICAS = {
  oxxo: 'Oxxo',
  subway: 'Subway',
  cantabria: 'Cantabria',
  newrest: 'Newrest',
  'juan valdez': 'Juan Valdez',
  keyfoods: 'Keyfoods',
  'key foods': 'Keyfoods',
  'el golfo': 'El Golfo',
  petrolera: 'Petrolera',
  petroleras: 'Petrolera',
  'carls jr': 'Carls jr',
  "carl's jr": 'Carls jr',
  carls: 'Carls jr',
  'streat burguer': 'Streat Burguer',
  'streat burger': 'Streat Burguer',
  sbarro: 'Sbarro',
  multiruteo: 'MULTIRUTEO'
};

export function normalizarCuenta(rawCuenta, fallbackSheet = 'MULTIRUTEO') {
  const clean = String(rawCuenta ?? '').trim();
  if (!clean) return fallbackSheet;
  const lower = clean.toLowerCase();
  if (lower === 'nan' || lower === 'none' || lower === 'null') return fallbackSheet;
  return CUENTAS_CANONICAS[lower] || clean;
}

export function inferirCuentaDesdeDestino(destino) {
  if (!destino || typeof destino !== 'string') return null;
  const d = destino.toUpperCase();
  if (/\bOXXO\b/.test(d)) return 'Oxxo';
  if (/\bSUBWAY\b/.test(d)) return 'Subway';
  if (/CANTABRIA/.test(d)) return 'Cantabria';
  if (/NEW\s*REST|NEWREST/.test(d)) return 'Newrest';
  if (/JUAN\s*VALDEZ/.test(d)) return 'Juan Valdez';
  if (/KEY\s*FOODS?/.test(d)) return 'Keyfoods';
  if (/EL\s*GOLFO/.test(d)) return 'El Golfo';
  if (/CARL'?S\s*JR|\bCARLS\b/.test(d)) return 'Carls jr';
  if (/STREAT\s*BURG(U?ER)?/.test(d)) return 'Streat Burguer';
  if (/SBARRO/.test(d)) return 'Sbarro';
  if (clasificarClientePetrolera(destino) !== 'OTROS') return 'Petrolera';
  return null;
}

// Matriz de estados prioritarios / base
export const COLUMNAS_ESTADO_BASE = ['2DA VUELTA', 'CDC', 'EN RUTA', 'EN EL PUNTO', 'ENTREGADO'];

// Estados considerados para cálculo de avance global
export const ESTADOS_AVANCE_GLOBAL = new Set([
  'ENTREGADO', 'EN EL PUNTO', 'RECHAZADO', 'L. CERRADO', 'PARCIAL', 'NO SALIO', 'RETORNANDO'
]);

// Grupos de estados para la barra combinada (de izquierda a derecha, iniciando siempre con Entregado)
export const ESTADOS_BARRA_COMBINADA = [
  { key: 'entregado', label: 'Entregado', states: ['ENTREGADO', 'EN EL PUNTO', 'PARCIAL'], barClass: 'bg-emerald-200', textClass: 'text-emerald-900' },
  { key: 'en_ruta', label: 'En ruta', states: ['EN RUTA'], barClass: 'bg-sky-200', textClass: 'text-sky-900' },
  { key: 'cargando', label: 'Cargando', states: ['LRI', 'CDC', 'POR SALIR'], barClass: 'bg-amber-200', textClass: 'text-amber-900' },
  { key: 'por_retirar', label: 'Por retirar (2DA VUELTA)', states: ['2DA VUELTA'], barClass: 'bg-purple-200', textClass: 'text-purple-900' },
  { key: 'redespacho', label: 'Redespacho', states: ['REDESPACHO'], barClass: 'bg-rose-200', textClass: 'text-rose-900' },
  { key: 'pendiente', label: 'Pendiente', states: ['PENDIENTE'], barClass: 'bg-slate-200', textClass: 'text-slate-700' }
];

// Clasificación de Clientes Petroleras
export function clasificarClientePetrolera(destino) {
  if (!destino || typeof destino !== 'string') return 'OTROS';
  const destUpper = destino.toUpperCase();
  if (/PRONTO|BARRA|EXPRESS|USS LOS LEONES|UAI STGO|METRO PEDRO DE VALDIVIA/.test(destUpper)) {
    return 'COPEC';
  }
  if (/SHELL|UPA|UPITA/.test(destUpper)) {
    return 'ENEX';
  }
  if (/ASTOP/.test(destUpper)) {
    return 'ESMAX';
  }
  return 'OTROS';
}

// Clasificación de Formato Copec
export function clasificarFormatoCopec(destino) {
  if (!destino || typeof destino !== 'string') return null;
  const destUpper = destino.toUpperCase();
  if (/EXPRESS/.test(destUpper)) {
    return 'Express';
  }
  if (/BARRA/.test(destUpper)) {
    return 'Barra';
  }
  if (/PRONTO|USS LOS LEONES|UAI STGO|METRO PEDRO DE VALDIVIA/.test(destUpper)) {
    return 'Pronto';
  }
  return null;
}

// Función para normalizar cualquier fecha a YYYY-MM-DD y DD-MM-YYYY
export function parseDateToIso(fVal) {
  if (!fVal) return null;
  
  if (fVal instanceof Date && !isNaN(fVal.getTime())) {
    const y = fVal.getUTCFullYear();
    const m = String(fVal.getUTCMonth() + 1).padStart(2, '0');
    const d = String(fVal.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Si es número de serie de Excel (e.g. 46181)
  if (typeof fVal === 'number' && fVal > 20000 && fVal < 80000) {
    const jsDate = new Date(Math.round((fVal - 25569) * 86400 * 1000));
    if (!isNaN(jsDate.getTime())) {
      const y = jsDate.getUTCFullYear();
      const m = String(jsDate.getUTCMonth() + 1).padStart(2, '0');
      const d = String(jsDate.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }

  const str = String(fVal).trim();
  if (!str) return null;

  // Separadores comunes: - o / o .
  const parts = str.split(/[T ]/)[0].split(/[-/.]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      // YYYY-MM-DD
      const y = parts[0];
      const m = parts[1].padStart(2, '0');
      const d = parts[2].padStart(2, '0');
      return `${y}-${m}-${d}`;
    } else {
      // DD-MM-YYYY (dayfirst=True)
      const d = parts[0].padStart(2, '0');
      const m = parts[1].padStart(2, '0');
      const y = parts[2].length === 2 ? '20' + parts[2] : parts[2];
      return `${y}-${m}-${d}`;
    }
  }

  return null;
}

export function isoToDmy(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '';
  const parts = isoStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return isoStr;
}

export function dmyToIso(dmyStr) {
  if (!dmyStr || typeof dmyStr !== 'string') return '';
  const clean = dmyStr.trim().replace(/[/.]/g, '-');
  const parts = clean.split('-');
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    }
    return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  }
  return clean;
}

// Retorna la fecha actual en Chile como 'YYYY-MM-DD' de forma determinística
export function getChileLocalDateString(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (e) {}
  return new Date(date.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

const ESTATUS_CACHE_KEY = 'keylogistics_estatus_diario_cache_v1';

const saveEstatusLocalCache = (record) => {
  try {
    if (record) localStorage.setItem(ESTATUS_CACHE_KEY, JSON.stringify(record));
  } catch (e) {}
};

const loadEstatusLocalCache = () => {
  try {
    const raw = localStorage.getItem(ESTATUS_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
};

const clearEstatusLocalCache = () => {
  try {
    localStorage.removeItem(ESTATUS_CACHE_KEY);
  } catch (e) {}
};

// Formatea el timestamp ISO al horario de actualización en Chile (DD-MM-YYYY HH:mm:ss)
export function formatUpdateTimestamp(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('es-CL', {
      timeZone: 'America/Santiago',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(d);
  } catch (e) {
    return '';
  }
}

// Verifica si un registro guardado sigue siendo válido hoy en Chile (hasta las 23:59:59)
export function isEstatusRecordValid(record, referenceDate = new Date()) {
  if (!record || typeof record !== 'object') return false;
  if (!record.processedData) return false;
  
  const todayChile = getChileLocalDateString(referenceDate);

  // 1. Si dateChile coincide con hoy en Chile
  if (record.dateChile && record.dateChile === todayChile) {
    return true;
  }

  // 2. Si savedAt fue guardado en la misma fecha local de Chile
  if (record.savedAt) {
    try {
      const savedDate = new Date(record.savedAt);
      if (!isNaN(savedDate.getTime())) {
        const savedChile = getChileLocalDateString(savedDate);
        if (savedChile === todayChile) {
          return true;
        }
      }
    } catch (e) {}
  }

  return false;
}

export default function EstatusDiario() {
  const { user } = useAuthStore();
  const isSuperadmin = String(user?.username || '').trim().toLowerCase() === 'superadmin';

  // Pestaña principal activa: 'matrices' (Reporte y Matrices) o 'carga' (Carga de Información)
  const [mainTab, setMainTab] = useState('matrices');

  // Estado del archivo y procesamiento
  const [file, setFile] = useState(null);
  const [workbook, setWorkbook] = useState(null);
  const [availableSheets, setAvailableSheets] = useState([]);
  const [availableDates, setAvailableDates] = useState([]);
  const [fechaCorte, setFechaCorte] = useState(() => isoToDmy(getChileLocalDateString(new Date()))); // Default estricto al día actual
  const [isProcessing, setIsProcessing] = useState(false);
  const [processedData, setProcessedData] = useState(null);
  const [remoteInfo, setRemoteInfo] = useState(null); // { uploadedBy, savedAt, dateChile }
  const [cachedDispMetrics, setCachedDispMetrics] = useState(null);
  const [dismissedUncoveredRoutes, setDismissedUncoveredRoutes] = useState([]);

  // Sub-pestañas de filtro de tablas
  const [activeTab, setActiveTab] = useState('all'); // 'all', 'rep4', 'rep2', 'rep3', 'rep1'
  const [isDragging, setIsDragging] = useState(false);

  // Estados para captura y copiado de imágenes
  const [capturingSection, setCapturingSection] = useState(null);
  const [copiedSection, setCopiedSection] = useState(null);

  // Referencias DOM para capturar las tablas y el reporte completo como imagen
  const tableRefRep4 = useRef(null);
  const tableRefRep4Estados = useRef(null);
  const tableRefRep2 = useRef(null);
  const tableRefRep3 = useRef(null);
  const tableRefRep1 = useRef(null);
  const fullReportRef = useRef(null);
  const fileInputRef = useRef(null);

  // Referencias para sincronización multi-computador (Realtime Broadcast + Polling liviano)
  const channelRef = useRef(null);
  const lastSavedAtRef = useRef(null);
  const lastUpdatedAtRef = useRef(null);
  const manualSyncRef = useRef(null);
  const [syncError, setSyncError] = useState(null);
  const [isSyncing, setIsSyncing] = useState(false);

  // Sincronización Realtime con Supabase + Polling automático cada 5s y verificación de vigencia diaria (23:59 hrs Chile)
  useEffect(() => {
    let isMounted = true;

    const validateRecordWithServerFallback = async (record) => {
      if (isEstatusRecordValid(record, new Date())) return true;
      try {
        const res = await fetch(window.location.origin, { method: 'HEAD', cache: 'no-store' });
        const dateHeader = res.headers.get('date');
        if (dateHeader) {
          const serverDate = new Date(dateHeader);
          if (!isNaN(serverDate.getTime())) {
            return isEstatusRecordValid(record, serverDate);
          }
        }
      } catch (e) {}
      return false;
    };

    const applyRemoteRecord = async (record, updatedAt = null, notifyUser = false) => {
      if (!isMounted) return;
      const isValid = await validateRecordWithServerFallback(record);
      if (!isMounted) return;
      if (!isValid) {
        clearEstatusLocalCache();
        if (lastSavedAtRef.current !== null) {
          lastSavedAtRef.current = null;
          lastUpdatedAtRef.current = null;
          setProcessedData(null);
          setRemoteInfo(null);
          setCachedDispMetrics(null);
          setDismissedUncoveredRoutes([]);
        }
        return;
      }

      setSyncError(null);

      saveEstatusLocalCache(record);
      const incomingStamp = record.savedAt || updatedAt || '';
      const isNewUpdate = incomingStamp && incomingStamp !== lastSavedAtRef.current;

      lastSavedAtRef.current = incomingStamp;
      if (updatedAt) {
        lastUpdatedAtRef.current = updatedAt;
      }

      setProcessedData(record.processedData);
      if (record.fechaCorte) setFechaCorte(record.fechaCorte);
      if (record.dispMetrics) setCachedDispMetrics(record.dispMetrics);
      setDismissedUncoveredRoutes(
        Array.isArray(record.dismissedUncoveredRoutes) ? record.dismissedUncoveredRoutes : []
      );
      setRemoteInfo({
        uploadedBy: record.uploadedBy || 'Usuario',
        savedAt: record.savedAt,
        dateChile: record.dateChile
      });

      if (!lastSavedAtRef.current || isNewUpdate) {
        setMainTab('matrices');
      }

      if (notifyUser && isNewUpdate) {
        toast.info(`Estatus diario actualizado automáticamente por ${record.uploadedBy || 'otro computador'}.`);
      }
    };

    const handleRemoteClear = (notifyUser = false) => {
      if (!isMounted) return;
      clearEstatusLocalCache();
      if (lastSavedAtRef.current !== null) {
        lastSavedAtRef.current = null;
        lastUpdatedAtRef.current = null;
        setProcessedData(null);
        setRemoteInfo(null);
        setCachedDispMetrics(null);
        setDismissedUncoveredRoutes([]);
        if (notifyUser) {
          toast.info('El estatus diario fue reiniciado desde otro computador.');
        }
      }
    };

    // Cargar caché local inmediatamente mientras se consulta Supabase
    const cachedRecord = loadEstatusLocalCache();
    if (cachedRecord && isEstatusRecordValid(cachedRecord)) {
      applyRemoteRecord(cachedRecord, cachedRecord.savedAt, false);
    }

    // 1. Cargar o verificar estatus activo en Supabase
    const loadRemoteStatus = async (isBackgroundCheck = false, isManual = false) => {
      if (isManual) setIsSyncing(true);
      try {
        // Si es chequeo periódico y ya tenemos versión cargada, consultar primero solo updated_at (~150 bytes)
        if (isBackgroundCheck && lastUpdatedAtRef.current) {
          const { data: meta, error: metaErr } = await supabase
            .from('planning_assignments')
            .select('updated_at')
            .eq('fecha', '__estatus_diario__')
            .maybeSingle();

          if (metaErr || !isMounted) return;

          if (!meta) {
            handleRemoteClear(true);
            return;
          }

          if (meta.updated_at && meta.updated_at === lastUpdatedAtRef.current) {
            return; // Sin cambios en el servidor
          }
        }

        const { data, error } = await supabase
          .from('planning_assignments')
          .select('*')
          .eq('fecha', '__estatus_diario__')
          .maybeSingle();

        if (error) {
          console.warn('Error consultando __estatus_diario__ en Supabase:', error);
          if (isMounted) {
            setSyncError(error.message || 'Error al consultar la base de datos.');
            if (isManual) toast.error('No se pudo sincronizar: ' + (error.message || 'Error de conexión'));
          }
          return;
        }
        if (!isMounted) return;
        setSyncError(null);

        if (data && data.assignments) {
          await applyRemoteRecord(data.assignments, data.updated_at, isBackgroundCheck);
          if (isManual) toast.success('Sincronización completada.');
        } else {
          handleRemoteClear(isBackgroundCheck);
          if (isManual) toast.info('No hay un reporte guardado en el servidor para hoy.');
        }
      } catch (err) {
        console.warn('Error al consultar estatus diario remoto en Supabase:', err);
        if (isMounted) {
          setSyncError(err?.message || 'Sin conexión al servidor.');
          if (isManual) toast.error('Error de red al sincronizar.');
        }
      } finally {
        if (isManual && isMounted) setIsSyncing(false);
      }
    };

    manualSyncRef.current = () => loadRemoteStatus(false, true);
    loadRemoteStatus(false);

    // 2. Canal Realtime con Broadcast directo + Postgres Changes para actualización instantánea entre computadores
    const channel = supabase
      .channel('realtime:estatus_diario', {
        config: { broadcast: { self: false } }
      })
      .on('broadcast', { event: 'estatus_diario_updated' }, (msg) => {
        if (!isMounted) return;
        const payload = msg?.payload;
        if (payload?.record) {
          applyRemoteRecord(payload.record, payload.updatedAt, true);
        } else {
          loadRemoteStatus(true);
        }
      })
      .on('broadcast', { event: 'estatus_diario_reset' }, () => {
        if (!isMounted) return;
        handleRemoteClear(true);
      })
      .on('postgres_changes', { 
        event: '*', 
        schema: 'public', 
        table: 'planning_assignments',
        filter: 'fecha=eq.__estatus_diario__'
      }, (payload) => {
        if (!isMounted) return;
        if (payload.eventType === 'DELETE' || !payload.new || !payload.new.assignments) {
          handleRemoteClear(true);
          return;
        }
        applyRemoteRecord(payload.new.assignments, payload.new.updated_at, true);
      })
      .subscribe();

    channelRef.current = channel;

    // 3. Respaldo de sincronización (5 min; Realtime ya sincroniza al instante) + al enfocar con cooldown de 30s
    let lastStatusFocusSyncAt = Date.now();
    const syncInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      lastStatusFocusSyncAt = Date.now();
      loadRemoteStatus(true);
    }, 300000);

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        const now = Date.now();
        if (now - lastStatusFocusSyncAt < 30000) return;
        lastStatusFocusSyncAt = now;
        loadRemoteStatus(true);
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      isMounted = false;
      clearInterval(syncInterval);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      channelRef.current = null;
      supabase.removeChannel(channel);
    };
  }, []);

  // 3. Monitoreo continuo de medianoche (23:59 hrs Hora Chile) para resetear automáticamente
  useEffect(() => {
    if (!processedData) return;

    const checkMidnightExpiry = () => {
      const todayChile = getChileLocalDateString(new Date());
      if (remoteInfo?.dateChile && remoteInfo.dateChile !== todayChile) {
        setProcessedData(null);
        setRemoteInfo(null);
        setFile(null);
        setWorkbook(null);
        toast.info('Medianoche alcanzada (23:59 hrs): El estatus diario se ha reiniciado automáticamente.');
      }
    };

    const interval = setInterval(checkMidnightExpiry, 20000);
    return () => clearInterval(interval);
  }, [processedData, remoteInfo]);

  // Función para reiniciar / limpiar el estatus manualmente si se desea cambiar antes de 23:59
  const handleResetStatus = async () => {
    if (!window.confirm('¿Deseas reiniciar y limpiar el estatus diario para todos los computadores?')) return;
    try {
      clearEstatusLocalCache();
      lastSavedAtRef.current = null;
      lastUpdatedAtRef.current = null;
      setProcessedData(null);
      setRemoteInfo(null);
      setCachedDispMetrics(null);
      setDismissedUncoveredRoutes([]);
      setFile(null);
      setWorkbook(null);
      await supabase.from('planning_assignments').delete().eq('fecha', '__estatus_diario__');
      if (channelRef.current) {
        try {
          await channelRef.current.send({
            type: 'broadcast',
            event: 'estatus_diario_reset',
            payload: { resetAt: new Date().toISOString() }
          });
        } catch (bErr) {}
      }
      toast.success('Estatus diario reiniciado exitosamente.');
    } catch (e) {
      toast.error('Error al reiniciar: ' + e.message);
    }
  };

  // Integración con Disponibilización y Tiendas Críticas
  const { transmittedAssignments, savedRuteoByDate, initPlanningFromDb } = usePlanningStore();
  const staffList = useStaffStore((state) => state.staffList);
  const fetchStaff = useStaffStore((state) => state.fetchStaff);
  const { findTiendaCritica } = useTiendasCriticasStore();
  const [dispRowsFromDb, setDispRowsFromDb] = useState(null);
  const [isLoadingDisp, setIsLoadingDisp] = useState(false);
  const [showUncoveredModal, setShowUncoveredModal] = useState(false);
  const [showRedespachosModal, setShowRedespachosModal] = useState(false);

  useEffect(() => {
    initPlanningFromDb?.();
    if (!staffList || staffList.length === 0) {
      fetchStaff?.();
    }
  }, [initPlanningFromDb]);

  // Cargar y sincronizar continuamente Disponibilización (Realtime + Evento local + Polling cada 5s)
  const activeDispDate = processedData?.fechaCorteDmy || fechaCorte;

  useEffect(() => {
    if (!activeDispDate) {
      setDispRowsFromDb(null);
      return;
    }
    const cleanF = normalizeDate(activeDispDate) || activeDispDate;
    let isMounted = true;
    let lastDispUpdatedAt = null;

    const applyIncomingDispRows = (rows, updatedAt = null) => {
      if (!isMounted || !Array.isArray(rows)) return;
      if (updatedAt) lastDispUpdatedAt = updatedAt;
      setDispRowsFromDb(rows);
      usePlanningStore.setState((state) => ({
        transmittedAssignments: {
          ...(state.transmittedAssignments || {}),
          [cleanF]: rows
        }
      }));
    };

    const fetchDisp = async (isBackgroundPoll = false) => {
      if (!isBackgroundPoll) setIsLoadingDisp(true);
      try {
        if (isBackgroundPoll && lastDispUpdatedAt) {
          const { data: meta, error: metaErr } = await supabase
            .from('planning_assignments')
            .select('fecha,updated_at')
            .or(`fecha.eq.${cleanF},fecha.eq.${activeDispDate}`);

          if (metaErr || !isMounted || !meta || meta.length === 0) return;
          const latestMeta = meta[0];
          if (latestMeta?.updated_at && latestMeta.updated_at === lastDispUpdatedAt) {
            return; // Sin cambios en Disponibilización
          }
        }

        const { data, error } = await supabase
          .from('planning_assignments')
          .select('*')
          .or(`fecha.eq.${cleanF},fecha.eq.${activeDispDate}`);
        if (!error && data && data.length > 0 && isMounted) {
          const found = data.find(d => Array.isArray(d.assignments));
          if (found && Array.isArray(found.assignments)) {
            applyIncomingDispRows(found.assignments, found.updated_at);
          }
        }
      } catch (e) {
        console.warn('Error al consultar Disponibilización en Supabase:', e);
      } finally {
        if (isMounted && !isBackgroundPoll) setIsLoadingDisp(false);
      }
    };

    fetchDisp(false);

    // 1. Escuchar cambios inmediatos hechos en Disponibilización en este mismo computador
    const handleLocalDispEvent = (ev) => {
      const evFecha = normalizeDate(ev?.detail?.fecha || '');
      if (evFecha === cleanF && Array.isArray(ev?.detail?.assignments)) {
        applyIncomingDispRows(ev.detail.assignments, new Date().toISOString());
      }
    };
    window.addEventListener('disponibilizacion-updated', handleLocalDispEvent);

    // 2. Suscripción Realtime a cambios de Disponibilización en Supabase para la fecha activa
    const dispChannel = supabase
      .channel(`realtime:disp_estatus_${cleanF}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'planning_assignments'
      }, (payload) => {
        if (!isMounted) return;
        const changedFecha = normalizeDate(payload?.new?.fecha || payload?.old?.fecha || '');
        if (changedFecha === cleanF && Array.isArray(payload?.new?.assignments)) {
          applyIncomingDispRows(payload.new.assignments, payload.new.updated_at);
        }
      })
      .subscribe();

    // 3. Respaldo cada 5 min (Realtime ya sincroniza cambios) + al enfocar pestaña con cooldown de 30s
    let lastDispFocusSyncAt = Date.now();
    const dispPollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      lastDispFocusSyncAt = Date.now();
      fetchDisp(true);
    }, 300000);

    const handleDispFocus = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        const now = Date.now();
        if (now - lastDispFocusSyncAt < 30000) return;
        lastDispFocusSyncAt = now;
        fetchDisp(true);
      }
    };
    window.addEventListener('focus', handleDispFocus);
    document.addEventListener('visibilitychange', handleDispFocus);

    return () => {
      isMounted = false;
      clearInterval(dispPollInterval);
      window.removeEventListener('disponibilizacion-updated', handleLocalDispEvent);
      window.removeEventListener('focus', handleDispFocus);
      document.removeEventListener('visibilitychange', handleDispFocus);
      supabase.removeChannel(dispChannel);
    };
  }, [activeDispDate]);

  // Obtener filas de disponibilización activas para la fecha (priorizando el estado más reciente sincronizado)
  const activeDispRows = useMemo(() => {
    if (!activeDispDate) return [];
    const cleanF = normalizeDate(activeDispDate) || activeDispDate;
    
    if (transmittedAssignments) {
      if (Array.isArray(transmittedAssignments[cleanF]) && transmittedAssignments[cleanF].length > 0) {
        return transmittedAssignments[cleanF];
      }
      if (Array.isArray(transmittedAssignments[activeDispDate]) && transmittedAssignments[activeDispDate].length > 0) {
        return transmittedAssignments[activeDispDate];
      }
      const match = Object.keys(transmittedAssignments).find(k => normalizeDate(k) === cleanF);
      if (match && Array.isArray(transmittedAssignments[match]) && transmittedAssignments[match].length > 0) {
        return transmittedAssignments[match];
      }
    }

    if (dispRowsFromDb && dispRowsFromDb.length > 0) return dispRowsFromDb;
    
    if (savedRuteoByDate) {
      if (savedRuteoByDate[cleanF]?.length > 0) return savedRuteoByDate[cleanF];
      if (savedRuteoByDate[activeDispDate]?.length > 0) return savedRuteoByDate[activeDispDate];
    }
    
    return [];
  }, [activeDispDate, dispRowsFromDb, transmittedAssignments, savedRuteoByDate]);

  // Métricas de Rutas Cubiertas vs No Cubiertas calculadas localmente
  const dispMetrics = useMemo(() => {
    return computeDispMetricsSummary(activeDispRows, dismissedUncoveredRoutes, staffList);
  }, [activeDispRows, dismissedUncoveredRoutes, staffList]);

  // Métricas efectivas: si el equipo actual ya calculó métricas las usa; si no, utiliza las cacheadas desde Supabase
  const effectiveDisp = useMemo(() => {
    if (dispMetrics.hasData) return dispMetrics;
    if (cachedDispMetrics && cachedDispMetrics.hasData) {
      if (!dismissedUncoveredRoutes || dismissedUncoveredRoutes.length === 0) {
        return cachedDispMetrics;
      }
      const dismissedSet = new Set(dismissedUncoveredRoutes.map(k => String(k || '').trim()).filter(Boolean));
      const remaining = (cachedDispMetrics.rutasNoCubiertas || []).filter((r, i) => {
        const key = r.routeKey || getUncoveredRouteKey(r, i);
        return !dismissedSet.has(key);
      });
      const total = cachedDispMetrics.total || 0;
      const noCubiertas = remaining.length;
      const cubiertas = Math.max(0, total - noCubiertas);
      return {
        ...cachedDispMetrics,
        cubiertas,
        noCubiertas,
        pctCubiertas: total > 0 ? (cubiertas / total) * 100 : 0,
        rutasNoCubiertas: remaining
      };
    }
    return dispMetrics;
  }, [dispMetrics, cachedDispMetrics, dismissedUncoveredRoutes]);

  // Quitar una ruta de "Rutas No Cubiertas" (solo superadmin, ej. rutas que salen sin Auxiliar)
  const handleDismissUncoveredRoute = async (routeItem, idx) => {
    if (!isSuperadmin) return;
    const routeKey = routeItem.routeKey || getUncoveredRouteKey(routeItem, idx);
    const nextDismissed = Array.from(new Set([...dismissedUncoveredRoutes, routeKey]));
    setDismissedUncoveredRoutes(nextDismissed);

    const baseMetrics = dispMetrics.hasData
      ? computeDispMetricsSummary(activeDispRows, nextDismissed, staffList)
      : (() => {
          const dismissedSet = new Set(nextDismissed.map(k => String(k || '').trim()).filter(Boolean));
          const remaining = (effectiveDisp.rutasNoCubiertas || []).filter((r, i) => {
            const k = r.routeKey || getUncoveredRouteKey(r, i);
            return !dismissedSet.has(k);
          });
          const total = effectiveDisp.total || 0;
          const noCubiertas = remaining.length;
          const cubiertas = Math.max(0, total - noCubiertas);
          return {
            ...effectiveDisp,
            cubiertas,
            noCubiertas,
            pctCubiertas: total > 0 ? (cubiertas / total) * 100 : 0,
            rutasNoCubiertas: remaining,
            hasData: true
          };
        })();

    setCachedDispMetrics(baseMetrics);

    try {
      const nowIso = new Date().toISOString();
      let baseRecord = loadEstatusLocalCache();

      const { data: remoteRow } = await supabase
        .from('planning_assignments')
        .select('assignments')
        .eq('fecha', '__estatus_diario__')
        .maybeSingle();

      if (remoteRow?.assignments) {
        baseRecord = remoteRow.assignments;
      }

      if (baseRecord) {
        const updatedRecord = {
          ...baseRecord,
          dispMetrics: baseMetrics,
          dismissedUncoveredRoutes: nextDismissed,
          savedAt: nowIso
        };

        saveEstatusLocalCache(updatedRecord);
        lastSavedAtRef.current = nowIso;
        lastUpdatedAtRef.current = nowIso;

        await supabase
          .from('planning_assignments')
          .upsert({
            fecha: '__estatus_diario__',
            assignments: updatedRecord,
            updated_at: nowIso
          }, { onConflict: 'fecha' });

        if (channelRef.current) {
          try {
            await channelRef.current.send({
              type: 'broadcast',
              event: 'estatus_diario_updated',
              payload: { record: updatedRecord, updatedAt: nowIso }
            });
          } catch (bErr) {}
        }
      }
      toast.success(`Ruta ${routeItem.ruta || `#${idx + 1}`} quitada de Rutas No Cubiertas.`);
    } catch (err) {
      console.warn('Error al persistir ruta quitada de no cubiertas:', err);
      toast.warning('Ruta quitada localmente, pero hubo un error al sincronizar con el servidor.');
    }
  };

  // Manejo de carga de archivo Excel
  const handleFileUpload = (selectedFile) => {
    if (!selectedFile) return;

    const fileExt = selectedFile.name.split('.').pop()?.toLowerCase();
    if (!['xlsx', 'xls', 'xlsm'].includes(fileExt)) {
      toast.error('Por favor selecciona un archivo Excel válido (.xlsx, .xls)');
      return;
    }

    setFile(selectedFile);
    setIsProcessing(true);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = XLSX.read(data, { type: 'array', cellDates: true });
        setWorkbook(wb);

        // Detectar hojas presentes coincidentes
        const found = wb.SheetNames.filter(name => 
          HOJAS_OBJETIVO.some(h => h.toLowerCase() === name.trim().toLowerCase())
        );
        setAvailableSheets(found);

        // Configurar por defecto la fecha de corte al día actual en Chile
        const todayChileIso = getChileLocalDateString(new Date());
        const todayChileDmy = isoToDmy(todayChileIso);
        setFechaCorte(todayChileDmy);

        // Muestreo ultra-liviano (máximo 150 filas finales por hoja) para detectar fechas recientes sin saturar la RAM
        const datesSet = new Set();
        let todayDetectedInFile = false;

        for (const sName of found) {
          const ws = wb.Sheets[sName];
          if (!ws) continue;
          const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
          if (rows.length < 2) continue;
          const headers = rows[0].map(h => String(h || '').trim().toLowerCase());
          const fIdx = headers.findIndex(h => h === 'fecha');
          if (fIdx === -1) continue;

          const startIdx = Math.max(1, rows.length - 150);
          for (let i = rows.length - 1; i >= startIdx; i--) {
            const val = rows[i][fIdx];
            const iso = parseDateToIso(val);
            if (iso && iso.startsWith('20')) {
              datesSet.add(iso);
              if (iso === todayChileIso) {
                todayDetectedInFile = true;
              }
            }
          }
          if (todayDetectedInFile) break;
        }

        const sortedDates = Array.from(datesSet).sort().reverse();
        setAvailableDates(sortedDates);

        if (todayDetectedInFile) {
          toast.success(`Archivo cargado (${found.length} hojas operativas). Se detectaron registros para el día actual (${todayChileDmy}).`);
        } else if (sortedDates.length > 0) {
          toast.info(`Archivo cargado (${found.length} hojas). Fecha seleccionada: ${todayChileDmy} (Modo optimizado: solo procesa el día actual).`);
        } else {
          toast.info(`Archivo cargado con ${found.length} hojas operativas.`);
        }
      } catch (err) {
        console.error(err);
        toast.error('Error al procesar el archivo Excel: ' + err.message);
      } finally {
        setIsProcessing(false);
      }
    };
    reader.readAsArrayBuffer(selectedFile);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  // Procesamiento de las 4 tablas pivote
  const procesarReporte = async () => {
    if (!workbook) {
      toast.error('Por favor carga primero un archivo Excel de operaciones.');
      return;
    }
    if (!fechaCorte || !fechaCorte.trim()) {
      toast.error('Por favor ingresa o selecciona la fecha de corte (DD-MM-YYYY).');
      return;
    }

    const isoTarget = dmyToIso(fechaCorte);
    if (!isoTarget || isoTarget.length < 8) {
      toast.error('Formato de fecha inválido. Ingrese una fecha en formato DD-MM-YYYY.');
      return;
    }

    setIsProcessing(true);

    try {
      // Mapa auxiliar desde Ruteo/Planificación del día para resolver filas MULTIRUTEO al cliente real
      const routeOpByRuta = new Map();
      const stopOpByDestino = new Map();
      const targetDmyNorm = normalizeDate(fechaCorte);
      const allTransmitted = usePlanningStore.getState().transmittedAssignments || {};
      const dayRoutes =
        allTransmitted[targetDmyNorm] ||
        allTransmitted[fechaCorte] ||
        allTransmitted[isoTarget] ||
        [];
      if (Array.isArray(dayRoutes)) {
        dayRoutes.forEach((r) => {
          const rKey = String(r.ruta || r.route || '').trim().toUpperCase();
          const rOp = getBriefingOperation(r);
          if (rKey && rOp && !['OTROS', 'MULTIRUTEO', 'REDESPACHO'].includes(rOp.toUpperCase())) {
            routeOpByRuta.set(rKey, rOp);
          }
          (r.paradas || []).forEach((p) => {
            const pDest = normalizeDestino(p?.destino);
            const pOp = inferirCuentaDesdeDestino(p?.destino) || getBriefingOperation(p) || getBriefingOperation(r);
            if (pDest && pOp && !['OTROS', 'MULTIRUTEO', 'REDESPACHO'].includes(String(pOp).toUpperCase())) {
              stopOpByDestino.set(pDest, pOp);
            }
          });
        });
      }

      // 1. Extracción y Limpieza de Hojas a consolidar
      const allRows = [];

      HOJAS_OBJETIVO.forEach(targetName => {
        const realSheetName = workbook.SheetNames.find(
          name => name.trim().toLowerCase() === targetName.toLowerCase()
        );
        if (!realSheetName) return;

        const ws = workbook.Sheets[realSheetName];
        if (!ws) return;

        const raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
        if (raw.length < 2) return;

        // Fila de encabezados normalizada a minúsculas
        const headers = raw[0].map(h => String(h || '').trim().toLowerCase());
        
        // Mapeo flexible de columnas clave (en orden de prioridad del alias)
        const findColIdx = (aliases, excludeIdx = -1) => {
          for (const alias of aliases) {
            const idx = headers.findIndex((h, i) => i !== excludeIdx && h === alias);
            if (idx !== -1) return idx;
          }
          return -1;
        };
        
        const rutaIdx = findColIdx(['ruta', 'id ruta', 'n_ruta', 'n° ruta']);
        const fechaIdx = findColIdx(['fecha', 'fec', 'date']);
        const estadoIdx = findColIdx(['estado', 'status', 'estatus']);
        const destinoIdx = findColIdx(['destino', 'local', 'nombre punto', 'cliente']);
        const codRechazoIdx = findColIdx([
          'cod. rechazo', 'cod rechazo', 'codigo rechazo', 'código rechazo',
          'cod_rechazo', 'cod.rechazo', 'motivo rechazo', 'causal rechazo', 'causal'
        ]);
        const esMultiruteo = targetName.toLowerCase() === 'multiruteo';
        const cuentaIdx = esMultiruteo
          ? findColIdx(['cuenta', 'operacion', 'operación', 'subcuenta', 'cliente', 'marca'], destinoIdx)
          : -1;

        if (rutaIdx === -1 || fechaIdx === -1 || estadoIdx === -1) {
          return;
        }

        // Lógica forward-fill (ffill) para la columna 'Ruta' (y 'Cuenta' en MULTIRUTEO si aplica)
        let lastRuta = '';
        let lastCuenta = '';

        for (let i = 1; i < raw.length; i++) {
          const row = raw[i];
          
          // Ruta con ffill
          const currentRuta = String(row[rutaIdx] || '').trim();
          if (currentRuta !== '') {
            lastRuta = currentRuta;
          }
          const rutaFinal = lastRuta;

          // Cuenta por fila (en MULTIRUTEO usa la columna cuenta/cliente/operación si existe)
          if (cuentaIdx !== -1) {
            const rawCta = String(row[cuentaIdx] || '').trim();
            if (rawCta !== '') {
              lastCuenta = rawCta;
            } else if (currentRuta !== '') {
              lastCuenta = '';
            }
          }
          const cuentaFinal = esMultiruteo
            ? normalizarCuenta(lastCuenta, targetName)
            : targetName;

          // Fecha: normalización con lógica dayfirst=True
          const fechaVal = row[fechaIdx];
          const rowIso = parseDateToIso(fechaVal);

          // Filtrar estrictamente por la fecha seleccionada
          if (rowIso !== isoTarget) {
            continue;
          }

          // Estado: strip().upper() y normalización de 'ENTREGADO F/H' -> 'ENTREGADO' (Requisito 5)
          let estado = String(row[estadoIdx] || '').trim().toUpperCase();
          if (!estado) continue;
          if (estado === 'ENTREGADO F/H' || estado === 'ENTREGADO F / H' || estado === 'ENTREGADO FH' || estado === 'ENTREGADO F-H') {
            estado = 'ENTREGADO';
          }

          // Destino y Cod. Rechazo
          const destino = destinoIdx !== -1 ? String(row[destinoIdx] || '').trim() : '';
          const codRechazo = codRechazoIdx !== -1 ? String(row[codRechazoIdx] || '').trim() : '';

          // Si la fila proviene de MULTIRUTEO y aún figura como MULTIRUTEO, resolver nombre real del cliente desde Destino o Planificación
          let cuentaResuelta = cuentaFinal;
          if (esMultiruteo && cuentaResuelta.toUpperCase() === 'MULTIRUTEO') {
            const inferred =
              inferirCuentaDesdeDestino(destino) ||
              stopOpByDestino.get(normalizeDestino(destino)) ||
              routeOpByRuta.get(String(rutaFinal || '').trim().toUpperCase());
            if (inferred) {
              cuentaResuelta = normalizarCuenta(inferred, inferred);
            }
          }

          // Clasificaciones especiales para Petrolera (aplica también si viene dentro de MULTIRUTEO)
          const cuentaLower = cuentaResuelta.toLowerCase();
          const esPetrolera =
            cuentaLower === 'petrolera' ||
            cuentaLower === 'petroleras' ||
            (esMultiruteo && cuentaLower === 'multiruteo' && clasificarClientePetrolera(destino) !== 'OTROS');
          let clientePetrolera = 'OTROS';
          let formatoCopec = null;
          if (esPetrolera) {
            clientePetrolera = clasificarClientePetrolera(destino);
            formatoCopec = clasificarFormatoCopec(destino);
          }

          allRows.push({
            Cuenta: cuentaResuelta,
            Ruta: rutaFinal,
            FechaIso: rowIso,
            Estado: estado,
            Destino: destino,
            CodRechazo: codRechazo,
            Clientes_Petroleras: clientePetrolera,
            Formato_Copec: formatoCopec
          });
        }
      });

      // Si no hay registros, advertir y detener la ejecución
      if (allRows.length === 0) {
        toast.warning(`No se encontraron registros para la fecha ${fechaCorte}. Verifique que la fecha coincida con los datos del archivo.`);
        setIsProcessing(false);
        return;
      }

      // Helper para construir tablas pivote
      const buildPivotTable = (rows, rowKey, calcAvance = false) => {
        const rowVals = Array.from(new Set(rows.map(r => r[rowKey]))).filter(Boolean).sort();
        const foundStates = Array.from(new Set(rows.map(r => r.Estado))).filter(Boolean);

        // Columnas base prioritarias siempre al inicio, luego los estados adicionales ordenados
        const otherStates = foundStates.filter(s => !COLUMNAS_ESTADO_BASE.includes(s)).sort();
        const stateCols = [...COLUMNAS_ESTADO_BASE, ...otherStates];

        const matrix = [];
        const colTotals = {};
        stateCols.forEach(c => (colTotals[c] = 0));
        let grandTotal = 0;

        rowVals.forEach(val => {
          const rowItems = rows.filter(r => r[rowKey] === val);
          const rowObj = { [rowKey]: val };
          let rowSum = 0;

          stateCols.forEach(st => {
            const cnt = rowItems.filter(r => r.Estado === st).length;
            rowObj[st] = cnt;
            rowSum += cnt;
            colTotals[st] += cnt;
          });

          rowObj['Total general'] = rowSum;
          grandTotal += rowSum;

          if (calcAvance) {
            const entregado = rowObj['ENTREGADO'] || 0;
            const enPunto = rowObj['EN EL PUNTO'] || 0;
            const avanceNum = rowSum > 0 ? ((entregado + enPunto) / rowSum) * 100 : 0;
            rowObj['Avance'] = `${avanceNum.toFixed(2)}%`;
            rowObj['_avanceNum'] = avanceNum;
          }

          matrix.push(rowObj);
        });

        // Fila Total General
        const totalRow = { [rowKey]: 'Total general' };
        stateCols.forEach(c => (totalRow[c] = colTotals[c]));
        totalRow['Total general'] = grandTotal;

        if (calcAvance) {
          const entregado = totalRow['ENTREGADO'] || 0;
          const enPunto = totalRow['EN EL PUNTO'] || 0;
          const avanceNum = grandTotal > 0 ? ((entregado + enPunto) / grandTotal) * 100 : 0;
          totalRow['Avance'] = `${avanceNum.toFixed(2)}%`;
          totalRow['_avanceNum'] = avanceNum;
        }

        matrix.push(totalRow);

        return { matrix, stateCols };
      };

      // 1. Reporte 1 (General): Filas por 'Cuenta', columnas estados + 'Total general'
      const rep1 = buildPivotTable(allRows, 'Cuenta', false);

      // 2. Reporte 2 (Clientes Petroleras): Filtrar Petrolera excluyendo 'OTROS'. Filas por 'Clientes_Petroleras' + 'Avance'
      const rowsPetrolera = allRows.filter(
        r => r.Clientes_Petroleras !== 'OTROS'
      );
      const rep2 = buildPivotTable(rowsPetrolera, 'Clientes_Petroleras', true);

      // 3. Reporte 3 (Formatos Copec): Filtrar registros Petrolera con formato no nulo + 'Avance'
      const rowsCopec = allRows.filter(
        r => r.Formato_Copec !== null
      );
      const rep3 = buildPivotTable(rowsCopec, 'Formato_Copec', true);

      // 4. Reporte 4 (Resumen de Avance por Cuenta): ['Cuenta de Destino', 'Registros Exitosos', 'Total General', 'Avance']
      const cuentasUnicas = Array.from(new Set(allRows.map(r => r.Cuenta))).sort();
      const rep4Rows = [];
      let grandExitosos = 0;
      let grandTotalRep4 = 0;

      cuentasUnicas.forEach(cta => {
        const ctaItems = allRows.filter(r => r.Cuenta === cta);
        const exitosos = ctaItems.filter(r => ESTADOS_AVANCE_GLOBAL.has(r.Estado)).length;
        const tot = ctaItems.length;
        grandExitosos += exitosos;
        grandTotalRep4 += tot;
        const pct = tot > 0 ? (exitosos / tot) * 100 : 0;

        rep4Rows.push({
          'Cuenta de Destino': cta,
          'Registros Exitosos': exitosos,
          'Total General': tot,
          'Avance': `${pct.toFixed(2)}%`,
          _avanceNum: pct
        });
      });

      const pctGlobal = grandTotalRep4 > 0 ? (grandExitosos / grandTotalRep4) * 100 : 0;
      rep4Rows.push({
        'Cuenta de Destino': 'Total general',
        'Registros Exitosos': grandExitosos,
        'Total General': grandTotalRep4,
        'Avance': `${pctGlobal.toFixed(2)}%`,
        _avanceNum: pctGlobal
      });

      // 5. Tiendas con Redespacho (Estado contiene REDESPACHO)
      const redespachosList = allRows
        .filter(r => r.Estado === 'REDESPACHO' || r.Estado.includes('REDESPACHO'))
        .map(r => ({
          cuenta: r.Cuenta,
          ruta: r.Ruta,
          destino: r.Destino || '-',
          estado: r.Estado
        }));
      const redespachosCount = redespachosList.length;

      // 6. Obtener filas del Ruteo del día para calcular Críticos Entregados y métricas de Disponibilización
      const targetDmy = isoToDmy(isoTarget);
      const cleanF = normalizeDate(targetDmy) || targetDmy;
      let ruteoRowsForDate = null;

      if (normalizeDate(activeDispDate) === cleanF && activeDispRows && activeDispRows.length > 0) {
        ruteoRowsForDate = activeDispRows;
      } else if (transmittedAssignments?.[cleanF]?.length > 0) {
        ruteoRowsForDate = transmittedAssignments[cleanF];
      } else if (transmittedAssignments?.[targetDmy]?.length > 0) {
        ruteoRowsForDate = transmittedAssignments[targetDmy];
      } else if (savedRuteoByDate?.[cleanF]?.length > 0) {
        ruteoRowsForDate = savedRuteoByDate[cleanF];
      } else if (savedRuteoByDate?.[targetDmy]?.length > 0) {
        ruteoRowsForDate = savedRuteoByDate[targetDmy];
      }

      if (!ruteoRowsForDate) {
        try {
          const { data: dData } = await supabase
            .from('planning_assignments')
            .select('*')
            .or(`fecha.eq.${cleanF},fecha.eq.${targetDmy}`);
          if (dData && dData.length > 0) {
            const found = dData.find(d => Array.isArray(d.assignments) && d.assignments.length > 0);
            if (found && found.assignments.length > 0) {
              ruteoRowsForDate = found.assignments;
            }
          }
        } catch (mErr) {
          console.warn('Error al consultar ruteo/disponibilización del día:', mErr);
        }
      }

      // Identificar destinos que son Tiendas Críticas en el Ruteo del día
      const ruteoCriticasNormSet = new Set();
      const ruteoCriticasIds = new Set();
      if (Array.isArray(ruteoRowsForDate)) {
        ruteoRowsForDate.forEach(r => {
          (r.paradas || []).forEach(p => {
            if (!p?.destino) return;
            const matchedCritica = findTiendaCritica(p.destino);
            if (matchedCritica) {
              const normP = normalizeDestino(p.destino);
              if (normP) ruteoCriticasNormSet.add(normP);
              const normM = normalizeDestino(matchedCritica.destino);
              if (normM) ruteoCriticasNormSet.add(normM);
              ruteoCriticasIds.add(matchedCritica.id || normM);
            }
          });
          if (r.ruteo_destino_prioritario) {
            String(r.ruteo_destino_prioritario).split('/').forEach(part => {
              const trimmed = part.trim();
              if (!trimmed) return;
              const matchedCritica = findTiendaCritica(trimmed);
              if (matchedCritica) {
                const normP = normalizeDestino(trimmed);
                if (normP) ruteoCriticasNormSet.add(normP);
                const normM = normalizeDestino(matchedCritica.destino);
                if (normM) ruteoCriticasNormSet.add(normM);
                ruteoCriticasIds.add(matchedCritica.id || normM);
              }
            });
          }
        });
      }

      const criticosRows = ruteoCriticasNormSet.size > 0
        ? allRows.filter(row => {
            if (!row.Destino) return false;
            const normRowDest = normalizeDestino(row.Destino);
            if (!normRowDest) return false;
            if (ruteoCriticasNormSet.has(normRowDest)) return true;
            for (const critNorm of ruteoCriticasNormSet) {
              if (normRowDest.length >= 5 && critNorm.length >= 5) {
                if (normRowDest.includes(critNorm) || critNorm.includes(normRowDest)) return true;
              }
            }
            const matched = findTiendaCritica(row.Destino);
            return matched ? ruteoCriticasIds.has(matched.id || normalizeDestino(matched.destino)) : false;
          })
        : [];

      const criticosTotal = criticosRows.length;
      const criticosExitosos = criticosRows.filter(r => ESTADOS_AVANCE_GLOBAL.has(r.Estado)).length;
      const pctCriticos = criticosTotal > 0 ? (criticosExitosos / criticosTotal) * 100 : 0;

      // 5b. Conteo de Cod. Rechazo para Pareto en Indicadores (sobre no entregas / 2da vuelta / redespacho o cualquier fila con código válido)
      const codRechazoCounts = {};
      allRows.forEach((r) => {
        const rawCod = String(r.CodRechazo || '').trim();
        if (!rawCod) return;
        const normCod = rawCod.toUpperCase();
        if (['-', '0', 'N/A', 'NA', 'NINGUNO', 'SIN RECHAZO', 'NULL', 'NAN'].includes(normCod)) return;
        codRechazoCounts[rawCod] = (codRechazoCounts[rawCod] || 0) + 1;
      });

      const dataToSave = {
        fechaCorteDmy: targetDmy,
        fechaIso: isoTarget,
        totalRegistros: allRows.length,
        totalCuentas: cuentasUnicas.length,
        grandExitosos,
        grandTotalRep4,
        pctGlobal,
        criticosTotal,
        criticosExitosos,
        pctCriticos,
        ruteoCriticosCount: ruteoCriticasNormSet.size,
        redespachosCount,
        redespachosList,
        codRechazoCounts,
        rep1,
        rep2,
        rep3,
        rep4: rep4Rows
      };

      const isSameFecha = normalizeDate(processedData?.fechaCorteDmy || '') === normalizeDate(targetDmy);
      const activeDismissed = isSameFecha ? dismissedUncoveredRoutes : [];
      if (!isSameFecha) setDismissedUncoveredRoutes([]);

      setProcessedData(dataToSave);
      const todayChile = getChileLocalDateString(new Date());

      // Calcular métricas de disponibilización actuales para persistirlas junto con el reporte
      let metricsToSave = dispMetrics.hasData
        ? (isSameFecha ? dispMetrics : computeDispMetricsSummary(activeDispRows, [], staffList))
        : null;

      // Si no estaban calculadas aún, computarlas desde ruteoRowsForDate
      if (!metricsToSave && Array.isArray(ruteoRowsForDate) && ruteoRowsForDate.length > 0) {
        metricsToSave = computeDispMetricsSummary(ruteoRowsForDate, activeDismissed, staffList);
      }

      if (metricsToSave) {
        // Optimizar tamaño del payload eliminando listas de paradas pesadas para sincronización instantánea
        metricsToSave = {
          total: metricsToSave.total,
          cubiertas: metricsToSave.cubiertas,
          noCubiertas: metricsToSave.noCubiertas,
          pctCubiertas: metricsToSave.pctCubiertas,
          rutasNoCubiertas: (metricsToSave.rutasNoCubiertas || []).map((r, idx) => ({
            routeKey: r.routeKey || getUncoveredRouteKey(r, idx),
            ruta: r.ruta,
            cliente: r.cliente,
            servicio: r.servicio,
            conductor_name: r.conductor_name,
            conductor: r.conductor,
            aux1_name: r.aux1_name,
            aux2_name: r.aux2_name,
            auxiliar: r.auxiliar,
            auxiliar_name: r.auxiliar_name,
            camion: r.camion,
            patente: r.patente,
            missingCond: r.missingCond,
            missingAux: r.missingAux,
            missingCam: r.missingCam
          })),
          hasData: true
        };
        setCachedDispMetrics(metricsToSave);
      }

      const nowIso = new Date().toISOString();
      const payload = {
        processedData: dataToSave,
        dispMetrics: metricsToSave,
        dismissedUncoveredRoutes: activeDismissed,
        fechaCorte: isoToDmy(isoTarget),
        dateChile: todayChile,
        savedAt: nowIso,
        uploadedBy: user?.name || user?.username || 'Usuario'
      };

      saveEstatusLocalCache(payload);
      lastSavedAtRef.current = nowIso;
      lastUpdatedAtRef.current = nowIso;

      setRemoteInfo({
        uploadedBy: payload.uploadedBy,
        savedAt: payload.savedAt,
        dateChile: todayChile
      });

      try {
        const { error: upsertErr } = await supabase
          .from('planning_assignments')
          .upsert({
            fecha: '__estatus_diario__',
            assignments: payload,
            updated_at: nowIso
          }, { onConflict: 'fecha' });

        if (upsertErr) throw upsertErr;

        // Guardar resumen diario liviano para consultas históricas por rango en Indicadores
        if (isoTarget) {
          supabase
            .from('planning_assignments')
            .upsert({
              fecha: `__estatus_hist__${isoTarget}`,
              assignments: {
                fechaCorte: payload.fechaCorte,
                fechaIso: isoTarget,
                rep1Matrix: dataToSave.rep1?.matrix || [],
                redespachosList: dataToSave.redespachosList || [],
                codRechazoCounts: dataToSave.codRechazoCounts || {},
                totalRegistros: dataToSave.totalRegistros || 0,
                savedAt: nowIso
              },
              updated_at: nowIso
            }, { onConflict: 'fecha' })
            .then(() => {})
            .catch(() => {});
        }

        // Emitir evento Broadcast en tiempo real a todos los demás computadores conectados
        if (channelRef.current) {
          try {
            await channelRef.current.send({
              type: 'broadcast',
              event: 'estatus_diario_updated',
              payload: {
                record: payload,
                updatedAt: nowIso
              }
            });
          } catch (bErr) {
            console.warn('Error enviando broadcast de estatus diario:', bErr);
          }
        }

        toast.success(`Estatus diario generado y sincronizado en tiempo real para todos los computadores.`);
      } catch (dbErr) {
        console.warn('Error al persistir estatus diario en Supabase:', dbErr);
        toast.success(`Reporte generado localmente con ${allRows.length} registros para el día ${isoToDmy(isoTarget)}.`);
      }

      // Respaldar automáticamente el Estatus Diario en Google Drive sin sobrescribir Disponibilización
      mergeAndUploadDayToDrive(isoToDmy(isoTarget), {
        estatusDiario: payload
      }).catch(() => {});

      // Cambiar automáticamente a la pestaña de Matrices
      setMainTab('matrices');
    } catch (err) {
      console.error(err);
      toast.error('Error durante la generación de tablas: ' + err.message);
    } finally {
      setIsProcessing(false);
    }
  };

  // Descarga directa a Excel con formato Resumen Operativo
  const handleExportExcel = () => {
    if (!processedData) {
      toast.error('No hay datos procesados para exportar.');
      return;
    }

    try {
      const { rep1, rep2, rep3, rep4, fechaCorteDmy } = processedData;
      const aoa = [];

      // Título con horario de última actualización
      const lastUpdateStr = formatUpdateTimestamp(remoteInfo?.savedAt) || formatUpdateTimestamp(new Date().toISOString());
      aoa.push([`REPORTE GENERAL DE DISTRIBUCIÓN — FECHA: ${fechaCorteDmy} | ÚLTIMA ACTUALIZACIÓN: ${lastUpdateStr} HRS`]);
      aoa.push([]);

      // 1. Reporte 1 (General)
      aoa.push(['1. Consolidado por Cuentas de Destino']);
      const rep1Headers = ['Cuenta', ...rep1.stateCols, 'Total general'];
      aoa.push(rep1Headers);
      rep1.matrix.forEach(row => {
        const rArr = [row['Cuenta']];
        rep1.stateCols.forEach(c => rArr.push(row[c] || 0));
        rArr.push(row['Total general'] || 0);
        aoa.push(rArr);
      });
      aoa.push([]);
      aoa.push([]);

      // 2. Reporte 2 (Clientes Petroleras)
      aoa.push(['2. Consolidado por Clientes Petroleras']);
      const rep2Headers = ['Clientes_Petroleras', ...rep2.stateCols, 'Total general', 'Avance'];
      aoa.push(rep2Headers);
      rep2.matrix.forEach(row => {
        const rArr = [row['Clientes_Petroleras']];
        rep2.stateCols.forEach(c => rArr.push(row[c] || 0));
        rArr.push(row['Total general'] || 0);
        rArr.push(row['Avance'] || '0.00%');
        aoa.push(rArr);
      });
      aoa.push([]);
      aoa.push([]);

      // 3. Reporte 3 (Formatos Copec)
      aoa.push(['3. Consolidado por Formatos (Copec)']);
      const rep3Headers = ['Formato_Copec', ...rep3.stateCols, 'Total general', 'Avance'];
      aoa.push(rep3Headers);
      rep3.matrix.forEach(row => {
        const rArr = [row['Formato_Copec']];
        rep3.stateCols.forEach(c => rArr.push(row[c] || 0));
        rArr.push(row['Total general'] || 0);
        rArr.push(row['Avance'] || '0.00%');
        aoa.push(rArr);
      });
      aoa.push([]);
      aoa.push([]);

      // 4. Reporte 4 (Resumen Avance)
      aoa.push(['4. Resumen de Avance por Cuenta de Destino']);
      aoa.push(['Cuenta de Destino', 'Registros Exitosos', 'Total General', 'Avance']);
      rep4.forEach(row => {
        aoa.push([
          row['Cuenta de Destino'],
          row['Registros Exitosos'],
          row['Total General'],
          row['Avance']
        ]);
      });

      // Crear Libro de Trabajo
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet(aoa);

      // Anchos de columna automáticos
      const colWidths = [{ wch: 28 }];
      for (let i = 1; i < 20; i++) {
        colWidths.push({ wch: 14 });
      }
      ws['!cols'] = colWidths;

      XLSX.utils.book_append_sheet(wb, ws, 'Resumen Operativo');

      const fileName = `Reporte_Distribucion_${fechaCorteDmy}.xlsx`;
      XLSX.writeFile(wb, fileName);
      toast.success(`Archivo descargado con éxito: ${fileName}`);
    } catch (err) {
      console.error(err);
      toast.error('Error al generar el archivo Excel: ' + err.message);
    }
  };

  // =========================================================================
  // COPIAR / DESCARGAR EN FORMATO IMAGEN (PNG ALTA DEFINICIÓN)
  // =========================================================================

  // Función para copiar un elemento al portapapeles en formato imagen PNG
  const handleCopyElementAsImage = async (elementRef, filenamePrefix, sectionKey) => {
    if (!elementRef || !elementRef.current) {
      toast.error('No se pudo encontrar el contenedor de la tabla.');
      return;
    }

    setCapturingSection(sectionKey);

    try {
      const el = elementRef.current;
      const scrollWidth = el.scrollWidth;
      const scrollHeight = el.scrollHeight;

      const blob = await toBlob(el, {
        backgroundColor: '#ffffff',
        pixelRatio: 2, // Alta definición para pantallas Retina y zoom nítido
        cacheBust: true,
        width: Math.max(scrollWidth, el.clientWidth),
        height: Math.max(scrollHeight, el.clientHeight),
        style: {
          overflow: 'visible',
          maxWidth: 'none',
          borderRadius: '16px'
        },
        filter: (node) => {
          // Ocultar los botones de acción para que no aparezcan dentro de la imagen copiada
          if (node.classList && node.classList.contains('no-export')) {
            return false;
          }
          return true;
        }
      });

      if (!blob) {
        throw new Error('No se pudo generar la imagen de la tabla.');
      }

      // Intentar copiar directamente al portapapeles como image/png
      let copiedViaClipboard = false;
      if (navigator.clipboard && typeof window.ClipboardItem !== 'undefined') {
        try {
          const item = new ClipboardItem({ 'image/png': blob });
          await navigator.clipboard.write([item]);
          copiedViaClipboard = true;
          setCopiedSection(sectionKey);
          toast.success('¡Imagen de la tabla copiada al portapapeles! Lista para pegar (Ctrl+V) en WhatsApp, Teams o correo.');
          setTimeout(() => setCopiedSection(null), 3000);
        } catch (clipErr) {
          console.warn('El navegador no permitió copiar directamente la imagen al portapapeles:', clipErr);
        }
      }

      // Si no se pudo copiar directamente al portapapeles (por restricciones del navegador), descargar como PNG
      if (!copiedViaClipboard) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filenamePrefix}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        setCopiedSection(sectionKey);
        toast.info(`Imagen descargada como ${a.download} (puedes pegarla o adjuntarla directamente).`);
        setTimeout(() => setCopiedSection(null), 3000);
      }
    } catch (err) {
      console.error('Error al generar imagen de la tabla:', err);
      toast.error('Error al generar imagen: ' + err.message);
    } finally {
      setCapturingSection(null);
    }
  };

  // Función para descargar un elemento directamente como imagen PNG
  const handleDownloadElementAsImage = async (elementRef, filenamePrefix, sectionKey) => {
    if (!elementRef || !elementRef.current) return;
    setCapturingSection(sectionKey);
    try {
      const el = elementRef.current;
      const scrollWidth = el.scrollWidth;
      const scrollHeight = el.scrollHeight;

      const dataUrl = await toPng(el, {
        backgroundColor: '#ffffff',
        pixelRatio: 2,
        cacheBust: true,
        width: Math.max(scrollWidth, el.clientWidth),
        height: Math.max(scrollHeight, el.clientHeight),
        style: {
          overflow: 'visible',
          maxWidth: 'none',
          borderRadius: '16px'
        },
        filter: (node) => !node.classList?.contains('no-export')
      });

      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${filenamePrefix}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast.success(`Imagen descargada con éxito: ${a.download}`);
    } catch (err) {
      console.error(err);
      toast.error('Error al descargar imagen: ' + err.message);
    } finally {
      setCapturingSection(null);
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-5 w-full">
      
      {/* 1. Aviso informativo de vigencia diaria hasta las 23:59 hrs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-amber-50/80 border border-amber-200/90 text-amber-950 shadow-2xs">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <Clock size={15} className="text-amber-700 shrink-0" />
          <span>
            Esta información estará disponible hasta las <strong className="font-black text-amber-900">23:59 horas</strong> (hora local Chile) y al día siguiente se eliminará automáticamente.
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white border border-amber-200 text-[11px] font-bold text-amber-800 shadow-2xs">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Sincronización multi-equipo en vivo
          </span>
          {processedData && (
            <button
              onClick={handleResetStatus}
              className="text-[11px] text-amber-800 hover:text-rose-600 font-bold underline transition-colors"
              title="Limpiar la información y seleccionar otra fecha"
            >
              Reiniciar ahora
            </button>
          )}
        </div>
      </div>

      {/* 2. Pestañas de Navegación Principal: Reporte y Matrices vs Carga de Información */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 pt-2.5 pb-2 rounded-2xl shadow-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMainTab('matrices')}
            className={`flex items-center gap-2 px-5 py-3 font-bold text-xs rounded-xl transition-all ${
              mainTab === 'matrices'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <BarChart3 size={16} />
            <span>Reporte y Matrices</span>
            {processedData && (
              <span className="w-2 h-2 rounded-full bg-emerald-400" title="Estatus activo disponible" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMainTab('carga')}
            className={`flex items-center gap-2 px-5 py-3 font-bold text-xs rounded-xl transition-all ${
              mainTab === 'carga'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <UploadCloud size={16} />
            <span>Carga de Información</span>
            {file && (
              <span className="w-2 h-2 rounded-full bg-emerald-400" title="Archivo cargado" />
            )}
          </button>
        </div>

        {/* Botón Consulta Temporal (Google Drive) para Estatus Diario */}
        <DriveTimeMachineButton
          currentMenu="Estatus Diario"
          activeDate={processedData?.fechaCorteDmy || fechaCorte}
          customCurrentDayPayload={
            processedData
              ? {
                  estatusDiario: {
                    processedData,
                    dispMetrics: effectiveDisp,
                    dismissedUncoveredRoutes,
                    fechaCorte: processedData?.fechaCorteDmy || fechaCorte,
                    savedAt: remoteInfo?.savedAt || new Date().toISOString(),
                    uploadedBy: remoteInfo?.uploadedBy || user?.name || 'Usuario'
                  }
                }
              : null
          }
          onSelectDate={(loadedFecha, dayData) => {
            setFechaCorte(loadedFecha);
            if (dayData?.estatusDiario?.processedData) {
              setProcessedData(dayData.estatusDiario.processedData);
              if (dayData.estatusDiario.dispMetrics) {
                setCachedDispMetrics(dayData.estatusDiario.dispMetrics);
              }
              setDismissedUncoveredRoutes(
                Array.isArray(dayData.estatusDiario.dismissedUncoveredRoutes)
                  ? dayData.estatusDiario.dismissedUncoveredRoutes
                  : []
              );
              setRemoteInfo({
                uploadedBy: `${dayData.estatusDiario.uploadedBy || 'Drive'} (Respaldo Histórico)`,
                savedAt: dayData.estatusDiario.savedAt || new Date().toISOString(),
                dateChile: getChileLocalDateString(new Date())
              });
              setMainTab('matrices');
            } else {
              toast.info(`Se cargó la Disponibilización de ${loadedFecha} desde Drive (este día no tenía matriz de Estatus Diario guardada).`);
            }
          }}
        />
      </div>

      {/* ========================================================================= */}
      {/* PESTAÑA 1: REPORTE Y MATRICES (Solo Tarjetas y Matrices)                  */}
      {/* ========================================================================= */}
      {mainTab === 'matrices' && (
        <div className="space-y-5 animate-in fade-in duration-200">
          
          {/* Encabezado de la Pestaña Matrices */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                  <BarChart3 size={22} />
                </div>
                <div>
                  <h1 className="text-xl font-black text-slate-800 tracking-tight">Estatus Diario de Distribución</h1>
                </div>
              </div>
            </div>

            {processedData ? (
              <div className="flex flex-wrap items-center gap-2">
                {remoteInfo && (
                  <div className="text-xs bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-slate-700 flex items-center gap-1.5 shadow-2xs">
                    <Clock size={14} className="text-blue-600 shrink-0" />
                    <span>Última actualización: <strong className="font-bold text-slate-900">{formatUpdateTimestamp(remoteInfo.savedAt) || 'Reciente'} hrs</strong></span>
                    <span className="text-slate-300">•</span>
                    <span>Cargado por: <strong className="font-bold text-slate-900">{remoteInfo.uploadedBy}</strong></span>
                  </div>
                )}

                {/* Botón para copiar el reporte completo en imagen */}
                <Button
                  onClick={() => handleCopyElementAsImage(fullReportRef, `Estatus_Diario_${processedData.fechaCorteDmy}`, 'full_report')}
                  disabled={capturingSection === 'full_report'}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center gap-1.5 shadow-xs transition-all text-xs"
                  title="Copiar todas las tarjetas y matrices como una sola imagen con diseño"
                >
                  {capturingSection === 'full_report' ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Generando imagen...</span>
                    </>
                  ) : copiedSection === 'full_report' ? (
                    <>
                      <Check size={14} />
                      <span>¡Reporte copiado!</span>
                    </>
                  ) : (
                    <>
                      <Camera size={14} />
                      <span>Copiar Reporte Completo</span>
                    </>
                  )}
                </Button>

                {/* Botón Descargar Excel */}
                <Button
                  onClick={handleExportExcel}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-2 shadow-xs transition-all text-xs"
                >
                  <Download size={15} />
                  <span>Descargar Reporte Excel</span>
                </Button>

                {/* Botón Limpiar */}
                <Button
                  onClick={handleResetStatus}
                  variant="outline"
                  className="border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-xs flex items-center gap-1.5 transition-all"
                  title="Limpiar y preparar para otra fecha"
                >
                  <RefreshCw size={13} />
                  <span>Limpiar</span>
                </Button>
              </div>
            ) : (
              <div>
                <Button
                  onClick={() => setMainTab('carga')}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs"
                >
                  <UploadCloud size={15} />
                  <span>Cargar Archivo de Operaciones</span>
                </Button>
              </div>
            )}
          </div>

          {/* Sub-tabs de Filtro de Vistas de Tablas */}
          {processedData && (
            <div className="flex items-center gap-1.5 border-b border-slate-200 pb-2 overflow-x-auto">
              {[
                { id: 'all', label: 'Ver Todo Consolidado' },
                { id: 'rep4', label: '1. Resumen de Avance por Cuenta' },
                { id: 'rep2', label: '2. Clientes Petroleras' },
                { id: 'rep3', label: '3. Formatos Copec' },
                { id: 'rep1', label: '4. Cuentas de Destino (General)' },
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all shrink-0 ${
                    activeTab === tab.id
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          {/* CONTENEDOR CAPTURABLE DE REPORTE Y MATRICES */}
          {processedData && (
            <div ref={fullReportRef} className="space-y-6 w-full p-2 bg-slate-50/60 rounded-2xl">
              
              {/* Encabezado ejecutivo del reporte (incluido en captura de imagen) */}
              <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center font-bold shrink-0">
                    <BarChart3 size={20} />
                  </div>
                  <div>
                    <h2 className="text-base font-black text-slate-800 tracking-tight">
                      REPORTE GENERAL DE DISTRIBUCIÓN — {processedData.fechaCorteDmy}
                    </h2>
                    <p className="text-xs text-slate-500 font-medium">
                      Keycore distribución • Consolidado exclusivo del día actual ({processedData.totalRegistros} registros)
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-lg text-slate-700 shrink-0 self-start sm:self-auto">
                  <Clock size={15} className="text-blue-600 shrink-0" />
                  <div>
                    <span className="text-[10px] text-slate-400 block uppercase font-bold leading-none">Última Actualización</span>
                    <span className="font-bold text-slate-900 leading-tight">
                      {formatUpdateTimestamp(remoteInfo?.savedAt) || 'Reciente'} hrs
                    </span>
                  </div>
                  {remoteInfo?.uploadedBy && (
                    <span className="text-[11px] text-slate-500 ml-1 font-semibold">({remoteInfo.uploadedBy})</span>
                  )}
                </div>
              </div>

              {/* Tarjetas KPI de Resumen si hay datos procesados */}
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5 animate-in fade-in duration-300">
                
                {/* TARJETA 1: RUTAS CUBIERTAS (DISPONIBILIZACIÓN) */}
                <div className="bg-white p-3.5 rounded-xl border border-emerald-200/90 shadow-2xs bg-gradient-to-br from-emerald-50/40 to-white">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black text-emerald-800 uppercase tracking-wider">Rutas Cubiertas</span>
                    <div className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                      <Truck size={15} />
                    </div>
                  </div>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <p className="text-2xl font-black text-emerald-700">
                      {effectiveDisp.hasData ? effectiveDisp.cubiertas : (isLoadingDisp ? '...' : 0)}
                    </p>
                    {effectiveDisp.hasData && (
                      <span className="text-xs font-bold text-emerald-600">/ {effectiveDisp.total}</span>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5 truncate">
                    {effectiveDisp.hasData 
                      ? `${effectiveDisp.pctCubiertas.toFixed(1)}% cobertura flota`
                      : (isLoadingDisp ? 'Consultando disponibilización...' : 'Sin datos en disponibilización')}
                  </p>
                </div>

                {/* TARJETA 2: RUTAS NO CUBIERTAS (DISPONIBILIZACIÓN) */}
                <div className="bg-white p-3.5 rounded-xl border border-rose-200/90 shadow-2xs bg-gradient-to-br from-rose-50/40 to-white">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black text-rose-800 uppercase tracking-wider">Rutas No Cubiertas</span>
                    <div className="w-7 h-7 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center">
                      <AlertTriangle size={15} />
                    </div>
                  </div>
                  <div className="mt-2 flex items-baseline justify-between">
                    <p className="text-2xl font-black text-rose-600">
                      {effectiveDisp.hasData ? effectiveDisp.noCubiertas : (isLoadingDisp ? '...' : 0)}
                    </p>
                    {effectiveDisp.noCubiertas > 0 && (
                      <button
                        onClick={() => setShowUncoveredModal(true)}
                        className="text-[10px] font-bold text-rose-700 hover:text-rose-900 bg-rose-100/70 hover:bg-rose-100 px-2 py-0.5 rounded-md flex items-center gap-1 transition-all no-export"
                        title="Ver listado de rutas no cubiertas"
                      >
                        <Eye size={12} />
                        <span>Ver cuáles</span>
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5 truncate">
                    {effectiveDisp.hasData 
                      ? (effectiveDisp.noCubiertas === 0 ? '¡100% rutas con conductor, auxiliar y camión!' : `${effectiveDisp.noCubiertas} rutas pendientes`)
                      : 'Sin disponibilización para la fecha'}
                  </p>
                </div>

                {/* TARJETA 3: TIENDAS CON REDESPACHOS */}
                {(() => {
                  const redespachos = processedData.redespachosList || [];
                  const redCount = processedData.redespachosCount ?? redespachos.length;
                  const hasRedespacho = redCount > 0;
                  return (
                    <div
                      className={`p-3.5 rounded-xl border shadow-2xs transition-colors ${
                        hasRedespacho
                          ? 'bg-red-600 border-red-700 text-white'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-[10px] font-black uppercase tracking-wider ${
                            hasRedespacho ? 'text-red-100' : 'text-slate-500'
                          }`}
                        >
                          Tiendas con redespachos
                        </span>
                        <AlertTriangle size={15} className={hasRedespacho ? 'text-white' : 'text-slate-400'} />
                      </div>
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <p className={`text-2xl font-black ${hasRedespacho ? 'text-white' : 'text-slate-800'}`}>
                          {redCount}
                        </p>
                        {hasRedespacho && (
                          <button
                            type="button"
                            onClick={() => setShowRedespachosModal(true)}
                            className="text-[10px] font-bold text-red-700 bg-white hover:bg-red-50 px-2 py-0.5 rounded-md flex items-center gap-1 transition-all no-export"
                            title="Ver detalle de tiendas con redespacho"
                          >
                            <Eye size={11} />
                            <span>Ver</span>
                          </button>
                        )}
                      </div>
                      {hasRedespacho ? (
                        <div className="mt-1.5 max-h-14 overflow-y-auto space-y-0.5 pr-1">
                          {redespachos.map((r, idx) => (
                            <p key={idx} className="text-[10px] text-red-50 font-semibold leading-tight truncate" title={`${r.destino} (${r.cuenta})`}>
                              • {r.destino || r.cuenta}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[10px] text-slate-400 mt-0.5 truncate">Sin redespachos detectados</p>
                      )}
                    </div>
                  );
                })()}

                {/* TARJETA 4: CRÍTICOS ENTREGADOS */}
                {(() => {
                  const pctCrit = processedData.pctCriticos ?? 0;
                  const critExitosos = processedData.criticosExitosos ?? 0;
                  const critTotal = processedData.criticosTotal ?? 0;
                  return (
                    <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Tiendas criticas entregadas</span>
                        <ShieldCheck size={15} className="text-indigo-500" />
                      </div>
                      <p className="text-2xl font-black text-slate-800 mt-2">{pctCrit.toFixed(2)}%</p>
                      <div className="w-full bg-slate-100 rounded-full h-1 mt-2 overflow-hidden">
                        <div
                          className="bg-indigo-500 h-1 rounded-full transition-all duration-500"
                          style={{ width: `${Math.min(pctCrit, 100)}%` }}
                        />
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 truncate">
                        {critTotal > 0
                          ? `${critExitosos} / ${critTotal} tiendas críticas`
                          : 'Sin tiendas críticas en ruteo'}
                      </p>
                    </div>
                  );
                })()}

                {/* TARJETA 5: TIENDAS CON ENTREGAS EXITOSAS */}
                {(() => {
                  const totalTiendasRep4 =
                    processedData.grandTotalRep4 ??
                    processedData.rep4?.find(r => r['Cuenta de destino'] === 'Total General')?.['Total General'] ??
                    processedData.totalRegistros ??
                    0;
                  return (
                    <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Tiendas con entregas exitosas</span>
                        <CheckCircle2 size={15} className="text-emerald-500" />
                      </div>
                      <p className="text-2xl font-black text-emerald-600 mt-2">
                        {processedData.grandExitosos}/{totalTiendasRep4}
                      </p>
                      <p className="text-[10px] text-slate-400 mt-0.5 truncate">Estados de avance global</p>
                    </div>
                  );
                })()}

                {/* TARJETA 6: AVANCE GENERAL */}
                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Avance Global</span>
                    <TrendingUp size={15} className="text-amber-500" />
                  </div>
                  <p className="text-2xl font-black text-slate-800 mt-2">{processedData.pctGlobal.toFixed(2)}%</p>
                  <div className="w-full bg-slate-100 rounded-full h-1 mt-2 overflow-hidden">
                    <div 
                      className="bg-emerald-500 h-1 rounded-full transition-all duration-500" 
                      style={{ width: `${Math.min(processedData.pctGlobal, 100)}%` }} 
                    />
                  </div>
                </div>

              </div>

              {/* CONTENIDO DE LAS TABLAS */}
              <div className="space-y-6 w-full">
                
                {/* TABLA 1 (SUPERIOR): RESUMEN DE AVANCE POR CUENTA DE DESTINO + DISTRIBUCIÓN DE ESTADOS */}
                {(activeTab === 'all' || activeTab === 'rep4') && (
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 w-full items-stretch">
                    {/* MATRIZ 1A (IZQUIERDA): RESUMEN DE AVANCE POR CUENTA DE DESTINO */}
                    <div 
                      ref={tableRefRep4} 
                      className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden w-full flex flex-col h-full"
                    >
                      <div className="px-5 py-3.5 xl:h-[78px] bg-gradient-to-r from-slate-50 via-white to-amber-50/40 border-b border-slate-200/80 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <span className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center text-xs font-black shrink-0 shadow-xs">
                              1
                            </span>
                            <h3 className="text-sm font-extrabold text-slate-900 tracking-tight truncate">
                              Resumen de Avance por Cuenta de Destino
                            </h3>
                          </div>
                          <p className="text-[10px] text-slate-500 mt-1 font-medium truncate" title="Exitosos: ENTREGADO, EN EL PUNTO, RECHAZADO, L. CERRADO, PARCIAL, NO SALIO, RETORNANDO">
                            Exitosos: ENTREGADO, EN EL PUNTO, RECHAZADO, L. CERRADO, PARCIAL, NO SALIO, RETORNANDO
                          </p>
                        </div>

                        {/* Botones de Copiar / Descargar Imagen */}
                        <div className="flex items-center gap-1.5 no-export shrink-0">
                          <button
                            onClick={() => handleCopyElementAsImage(tableRefRep4, `1_Resumen_Avance_${processedData.fechaCorteDmy}`, 'rep4')}
                            disabled={capturingSection === 'rep4'}
                            className={`text-xs px-3 py-1.5 rounded-xl border flex items-center gap-1.5 font-semibold transition-all shadow-2xs ${
                              copiedSection === 'rep4'
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                            title="Copiar tabla como imagen con diseño para pegar en WhatsApp, Teams o correo"
                          >
                            {capturingSection === 'rep4' ? (
                              <>
                                <RefreshCw size={13} className="animate-spin text-slate-600" />
                                <span>Generando...</span>
                              </>
                            ) : copiedSection === 'rep4' ? (
                              <>
                                <Check size={13} className="text-white" />
                                <span>¡Copiada!</span>
                              </>
                            ) : (
                              <>
                                <Camera size={13} className="text-slate-600" />
                                <span>Copiar</span>
                              </>
                            )}
                          </button>
                          <button
                            onClick={() => handleDownloadElementAsImage(tableRefRep4, `1_Resumen_Avance_${processedData.fechaCorteDmy}`, 'rep4_dl')}
                            className="p-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-all shadow-2xs"
                            title="Descargar imagen PNG de esta tabla"
                          >
                            <Download size={13} />
                          </button>
                        </div>
                      </div>

                      <div className="overflow-x-auto w-full flex-1">
                        <table className="w-full text-xs text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-900 text-slate-100 font-bold text-[11px] uppercase tracking-wider h-10">
                              <th className="px-4 border-r border-slate-800">Cuenta de Destino</th>
                              <th className="px-3 text-center border-r border-slate-800">Exitosos</th>
                              <th className="px-3 text-center border-r border-slate-800">Total</th>
                              <th className="px-4 text-left min-w-[210px]">Progreso Visual</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {processedData.rep4.map((row, idx) => {
                              const isTotal = row['Cuenta de Destino'] === 'Total general';
                              const pctNum = row._avanceNum || 0;
                              return (
                                <tr
                                  key={idx}
                                  className={`h-11 ${isTotal 
                                    ? 'bg-slate-100/90 font-bold text-slate-900 border-t-2 border-slate-300' 
                                    : idx % 2 === 1 ? 'bg-slate-50/50 hover:bg-slate-100/60 transition-colors' : 'bg-white hover:bg-slate-100/60 transition-colors'
                                  }`}
                                >
                                  <td className="px-4 font-semibold text-slate-800 border-r border-slate-100 whitespace-nowrap">
                                    {row['Cuenta de Destino']}
                                  </td>
                                  <td className="px-3 text-center font-semibold text-slate-700 border-r border-slate-100 tabular-nums">
                                    {row['Registros Exitosos']}
                                  </td>
                                  <td className="px-3 text-center font-semibold text-slate-700 border-r border-slate-100 tabular-nums">
                                    {row['Total General']}
                                  </td>
                                  <td className="px-4">
                                    <div className="flex items-center gap-3">
                                      <div className="flex-1 bg-slate-100 rounded-full h-2.5 overflow-hidden ring-1 ring-slate-200/70">
                                        <div
                                          className={`h-2.5 rounded-full transition-all duration-500 bg-gradient-to-r ${
                                            pctNum >= 80 ? 'from-emerald-500 to-teal-500' :
                                            pctNum >= 50 ? 'from-amber-400 to-orange-500' : 'from-sky-500 to-blue-600'
                                          }`}
                                          style={{ width: `${Math.min(pctNum, 100)}%` }}
                                        />
                                      </div>
                                      <span
                                        className={`text-xs font-extrabold px-2.5 py-0.5 rounded-lg min-w-[62px] text-center tabular-nums border shadow-2xs ${
                                          pctNum >= 80
                                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                            : pctNum >= 50
                                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                                            : 'bg-sky-50 text-sky-800 border-sky-200'
                                        }`}
                                      >
                                        {row['Avance'] || `${pctNum.toFixed(2)}%`}
                                      </span>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* MATRIZ 1B (DERECHA): DISTRIBUCIÓN PORCENTUAL DE ESTADOS POR CUENTA (BARRA COMBINADA) */}
                    <div
                      ref={tableRefRep4Estados}
                      className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden w-full flex flex-col h-full"
                    >
                      <div className="px-5 py-3.5 xl:h-[78px] bg-gradient-to-r from-slate-50 via-white to-sky-50/40 border-b border-slate-200/80 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex items-center flex-wrap gap-x-2.5 gap-y-1.5">
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center text-xs font-black shrink-0 shadow-xs">
                              <BarChart3 size={14} />
                            </span>
                            <h3 className="text-sm font-extrabold text-slate-900 tracking-tight whitespace-nowrap">
                              Distribución de Estados por Cuenta (%)
                            </h3>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {ESTADOS_BARRA_COMBINADA.map(g => (
                              <span
                                key={g.key}
                                className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 bg-white px-1.5 py-0.5 rounded-md border border-slate-200/80 shadow-2xs whitespace-nowrap"
                              >
                                <span className={`w-2 h-2 rounded-full ${g.barClass} ring-1 ring-black/10`} />
                                {g.label}
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* Botones de Copiar / Descargar Imagen */}
                        <div className="flex items-center gap-1.5 no-export shrink-0">
                          <button
                            onClick={() => handleCopyElementAsImage(tableRefRep4Estados, `1B_Distribucion_Estados_${processedData.fechaCorteDmy}`, 'rep4_estados')}
                            disabled={capturingSection === 'rep4_estados'}
                            className={`text-xs px-3 py-1.5 rounded-xl border flex items-center gap-1.5 font-semibold transition-all shadow-2xs ${
                              copiedSection === 'rep4_estados'
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                            title="Copiar gráfico como imagen para pegar en WhatsApp, Teams o correo"
                          >
                            {capturingSection === 'rep4_estados' ? (
                              <>
                                <RefreshCw size={13} className="animate-spin text-slate-600" />
                                <span>Generando...</span>
                              </>
                            ) : copiedSection === 'rep4_estados' ? (
                              <>
                                <Check size={13} className="text-white" />
                                <span>¡Copiada!</span>
                              </>
                            ) : (
                              <>
                                <Camera size={13} className="text-slate-600" />
                                <span>Copiar</span>
                              </>
                            )}
                          </button>
                          <button
                            onClick={() => handleDownloadElementAsImage(tableRefRep4Estados, `1B_Distribucion_Estados_${processedData.fechaCorteDmy}`, 'rep4_estados_dl')}
                            className="p-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-all shadow-2xs"
                            title="Descargar imagen PNG de este gráfico"
                          >
                            <Download size={13} />
                          </button>
                        </div>
                      </div>

                      <div className="overflow-x-auto w-full flex-1">
                        <table className="w-full text-xs text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-900 text-slate-100 font-bold text-[11px] uppercase tracking-wider h-10">
                              <th className="px-4 border-r border-slate-800 w-36">Cuenta</th>
                              <th className="px-4">
                                <div className="flex items-center justify-between gap-2">
                                  <span>Composición por Estado (%)</span>
                                  <span className="text-[10px] font-medium text-slate-400 normal-case tracking-normal">
                                    ← Entregado · · · Pendiente →
                                  </span>
                                </div>
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {(processedData.rep1?.matrix || []).map((row, idx) => {
                              const cuenta = row.Cuenta;
                              const isTotal = cuenta === 'Total general';
                              const total = Number(row['Total general']) || 0;

                              const segments = ESTADOS_BARRA_COMBINADA.map(g => {
                                const count = g.states.reduce((acc, st) => acc + (Number(row[st]) || 0), 0);
                                const pct = total > 0 ? (count / total) * 100 : 0;
                                return { ...g, count, pct };
                              });

                              const knownSum = segments.reduce((acc, s) => acc + s.count, 0);
                              const otrosCount = Math.max(0, total - knownSum);
                              const otrosPct = total > 0 ? (otrosCount / total) * 100 : 0;

                              return (
                                <tr
                                  key={idx}
                                  className={`h-11 ${isTotal
                                    ? 'bg-slate-100/90 font-bold text-slate-900 border-t-2 border-slate-300'
                                    : idx % 2 === 1 ? 'bg-slate-50/50 hover:bg-slate-100/60 transition-colors' : 'bg-white hover:bg-slate-100/60 transition-colors'
                                  }`}
                                >
                                  <td className="px-4 font-semibold text-slate-800 border-r border-slate-100 whitespace-nowrap">
                                    {cuenta}
                                  </td>
                                  <td className="px-4">
                                    <div className="w-full h-6 bg-slate-100 rounded-lg overflow-hidden flex ring-1 ring-slate-200/80 shadow-2xs">
                                      {segments.map(seg => {
                                        if (seg.pct <= 0) return null;
                                        return (
                                          <div
                                            key={seg.key}
                                            style={{ width: `${seg.pct}%` }}
                                            className={`${seg.barClass} ${seg.textClass} h-full flex items-center justify-center text-[10px] font-extrabold tabular-nums transition-all duration-300 border-r border-white/60 last:border-r-0 hover:brightness-95`}
                                            title={`${seg.label}: ${seg.count} (${seg.pct.toFixed(1)}%)`}
                                          >
                                            {seg.pct >= 5 ? `${seg.pct.toFixed(0)}%` : ''}
                                          </div>
                                        );
                                      })}
                                      {otrosPct > 0 && (
                                        <div
                                          style={{ width: `${otrosPct}%` }}
                                          className="bg-stone-300 text-stone-800 h-full flex items-center justify-center text-[10px] font-extrabold tabular-nums hover:brightness-95"
                                          title={`Otros estados: ${otrosCount} (${otrosPct.toFixed(1)}%)`}
                                        >
                                          {otrosPct >= 5 ? `${otrosPct.toFixed(0)}%` : ''}
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* MATRIZ 2 Y MATRIZ 3: DESPLEGADAS HORIZONTALMENTE DE EXTREMO A EXTREMO */}
                {(activeTab === 'all' || activeTab === 'rep2' || activeTab === 'rep3') && (
                  <div className={`grid gap-6 w-full ${
                    activeTab === 'all' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
                  }`}>
                    
                    {/* TABLA 2: CLIENTES PETROLERAS */}
                    {(activeTab === 'all' || activeTab === 'rep2') && (
                      <div 
                        ref={tableRefRep2}
                        className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col justify-between w-full"
                      >
                        <div>
                          <div className="p-4 bg-emerald-50/70 border-b border-emerald-100 flex items-center justify-between">
                            <div>
                              <h3 className="text-sm font-black text-emerald-950 tracking-tight flex items-center gap-2">
                                <span className="w-6 h-6 rounded-md bg-emerald-700 text-white flex items-center justify-center text-xs font-black">2</span>
                                Consolidado por Clientes Petroleras
                              </h3>
                              <p className="text-[11px] text-emerald-800 mt-0.5 font-medium">
                                Filtrado para cuenta Petrolera (COPEC, ENEX, ESMAX)
                              </p>
                            </div>

                            {/* Botones de Copiar / Descargar Imagen */}
                            <div className="flex items-center gap-1.5 no-export">
                              <button
                                onClick={() => handleCopyElementAsImage(tableRefRep2, `2_Clientes_Petroleras_${processedData.fechaCorteDmy}`, 'rep2')}
                                disabled={capturingSection === 'rep2'}
                                className={`text-xs px-3 py-1.5 rounded-xl border flex items-center gap-1.5 font-bold transition-all shadow-2xs ${
                                  copiedSection === 'rep2'
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white hover:bg-emerald-100/70 text-emerald-900 border-emerald-200'
                                }`}
                                title="Copiar tabla como imagen con diseño para pegar en WhatsApp, Teams o correo"
                              >
                                {capturingSection === 'rep2' ? (
                                  <>
                                    <RefreshCw size={13} className="animate-spin text-emerald-700" />
                                    <span>Generando imagen...</span>
                                  </>
                                ) : copiedSection === 'rep2' ? (
                                  <>
                                    <Check size={13} className="text-white" />
                                    <span>¡Imagen copiada!</span>
                                  </>
                                ) : (
                                  <>
                                    <Camera size={13} className="text-emerald-700" />
                                    <span>Copiar imagen</span>
                                  </>
                                )}
                              </button>
                              <button
                                onClick={() => handleDownloadElementAsImage(tableRefRep2, `2_Clientes_Petroleras_${processedData.fechaCorteDmy}`, 'rep2_dl')}
                                className="p-1.5 rounded-xl border border-emerald-200 bg-white hover:bg-emerald-100/70 text-emerald-800 transition-all shadow-2xs"
                                title="Descargar imagen PNG de esta tabla"
                              >
                                <Download size={13} />
                              </button>
                            </div>
                          </div>

                          <div className="overflow-x-auto w-full">
                            <table className="w-full text-xs text-left border-collapse">
                              <thead>
                                <tr className="bg-emerald-800 text-white font-bold text-[11px] uppercase">
                                  <th className="py-2.5 px-3 border-r border-emerald-700">Clientes_Petroleras</th>
                                  {processedData.rep2.stateCols.map(col => (
                                    <th key={col} className="py-2.5 px-2.5 text-center border-r border-emerald-700 whitespace-nowrap">
                                      {col}
                                    </th>
                                  ))}
                                  <th className="py-2.5 px-3 text-right bg-emerald-900 border-r border-emerald-800">Total</th>
                                  <th className="py-2.5 px-3 text-right bg-emerald-950">Avance</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {processedData.rep2.matrix.map((row, idx) => {
                                  const isTotal = row['Clientes_Petroleras'] === 'Total general';
                                  return (
                                    <tr
                                      key={idx}
                                      className={isTotal 
                                        ? 'bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300' 
                                        : 'bg-white hover:bg-emerald-50/30'
                                      }
                                    >
                                      <td className="py-2.5 px-3 font-semibold text-slate-800 border-r border-slate-100">
                                        {row['Clientes_Petroleras']}
                                      </td>
                                      {processedData.rep2.stateCols.map(col => (
                                        <td key={col} className="py-2.5 px-2.5 text-center text-slate-600 border-r border-slate-100">
                                          {row[col] > 0 ? (
                                            <span className="font-semibold text-slate-800">{row[col]}</span>
                                          ) : (
                                            <span className="text-slate-300">0</span>
                                          )}
                                        </td>
                                      ))}
                                      <td className="py-2.5 px-3 text-right font-bold text-slate-900 bg-slate-50/50 border-r border-slate-200">
                                        {row['Total general']}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-black text-emerald-700 bg-emerald-50/40">
                                        {row['Avance']}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="p-3 bg-emerald-50/30 border-t border-emerald-100 text-[11px] text-emerald-800 font-medium">
                          * Avance = (ENTREGADO + EN EL PUNTO) / Total general
                        </div>
                      </div>
                    )}

                    {/* TABLA 3: FORMATOS COPEC */}
                    {(activeTab === 'all' || activeTab === 'rep3') && (
                      <div 
                        ref={tableRefRep3}
                        className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col justify-between w-full"
                      >
                        <div>
                          <div className="p-4 bg-teal-50/70 border-b border-teal-100 flex items-center justify-between">
                            <div>
                              <h3 className="text-sm font-black text-teal-950 tracking-tight flex items-center gap-2">
                                <span className="w-6 h-6 rounded-md bg-teal-700 text-white flex items-center justify-center text-xs font-black">3</span>
                                Consolidado por Formatos (Copec)
                              </h3>
                              <p className="text-[11px] text-teal-800 mt-0.5 font-medium">
                                Segmentación Express, Barra y Pronto
                              </p>
                            </div>

                            {/* Botones de Copiar / Descargar Imagen */}
                            <div className="flex items-center gap-1.5 no-export">
                              <button
                                onClick={() => handleCopyElementAsImage(tableRefRep3, `3_Formatos_Copec_${processedData.fechaCorteDmy}`, 'rep3')}
                                disabled={capturingSection === 'rep3'}
                                className={`text-xs px-3 py-1.5 rounded-xl border flex items-center gap-1.5 font-bold transition-all shadow-2xs ${
                                  copiedSection === 'rep3'
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white hover:bg-teal-100/70 text-teal-900 border-teal-200'
                                }`}
                                title="Copiar tabla como imagen con diseño para pegar en WhatsApp, Teams o correo"
                              >
                                {capturingSection === 'rep3' ? (
                                  <>
                                    <RefreshCw size={13} className="animate-spin text-teal-700" />
                                    <span>Generando imagen...</span>
                                  </>
                                ) : copiedSection === 'rep3' ? (
                                  <>
                                    <Check size={13} className="text-white" />
                                    <span>¡Imagen copiada!</span>
                                  </>
                                ) : (
                                  <>
                                    <Camera size={13} className="text-teal-700" />
                                    <span>Copiar imagen</span>
                                  </>
                                )}
                              </button>
                              <button
                                onClick={() => handleDownloadElementAsImage(tableRefRep3, `3_Formatos_Copec_${processedData.fechaCorteDmy}`, 'rep3_dl')}
                                className="p-1.5 rounded-xl border border-teal-200 bg-white hover:bg-teal-100/70 text-teal-800 transition-all shadow-2xs"
                                title="Descargar imagen PNG de esta tabla"
                              >
                                <Download size={13} />
                              </button>
                            </div>
                          </div>

                          <div className="overflow-x-auto w-full">
                            <table className="w-full text-xs text-left border-collapse">
                              <thead>
                                <tr className="bg-teal-800 text-white font-bold text-[11px] uppercase">
                                  <th className="py-2.5 px-3 border-r border-teal-700">Formato_Copec</th>
                                  {processedData.rep3.stateCols.map(col => (
                                    <th key={col} className="py-2.5 px-2.5 text-center border-r border-teal-700 whitespace-nowrap">
                                      {col}
                                    </th>
                                  ))}
                                  <th className="py-2.5 px-3 text-right bg-teal-900 border-r border-teal-800">Total</th>
                                  <th className="py-2.5 px-3 text-right bg-teal-950">Avance</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {processedData.rep3.matrix.map((row, idx) => {
                                  const isTotal = row['Formato_Copec'] === 'Total general';
                                  return (
                                    <tr
                                      key={idx}
                                      className={isTotal 
                                        ? 'bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300' 
                                        : 'bg-white hover:bg-teal-50/30'
                                      }
                                    >
                                      <td className="py-2.5 px-3 font-semibold text-slate-800 border-r border-slate-100">
                                        {row['Formato_Copec']}
                                      </td>
                                      {processedData.rep3.stateCols.map(col => (
                                        <td key={col} className="py-2.5 px-2.5 text-center text-slate-600 border-r border-slate-100">
                                          {row[col] > 0 ? (
                                            <span className="font-semibold text-slate-800">{row[col]}</span>
                                          ) : (
                                            <span className="text-slate-300">0</span>
                                          )}
                                        </td>
                                      ))}
                                      <td className="py-2.5 px-3 text-right font-bold text-slate-900 bg-slate-50/50 border-r border-slate-200">
                                        {row['Total general']}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-black text-teal-700 bg-teal-50/40">
                                        {row['Avance']}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="p-3 bg-teal-50/30 border-t border-teal-100 text-[11px] text-teal-800 font-medium">
                          * Avance = (ENTREGADO + EN EL PUNTO) / Total general
                        </div>
                      </div>
                    )}

                  </div>
                )}

                {/* TABLA 4 (INFERIOR): CONSOLIDADO POR CUENTAS DE DESTINO (GENERAL) */}
                {(activeTab === 'all' || activeTab === 'rep1') && (
                  <div 
                    ref={tableRefRep1}
                    className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden w-full"
                  >
                    <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-black text-slate-800 tracking-tight flex items-center gap-2">
                          <span className="w-6 h-6 rounded-md bg-blue-600 text-white flex items-center justify-center text-xs font-black">4</span>
                          Consolidado por Cuentas de Destino (General)
                        </h3>
                        <p className="text-[11px] text-slate-500 mt-0.5 font-medium">
                          Filas por cuenta, matriz completa de estados operativos y suma total
                        </p>
                      </div>

                      {/* Botones de Copiar / Descargar Imagen */}
                      <div className="flex items-center gap-1.5 no-export">
                        <button
                          onClick={() => handleCopyElementAsImage(tableRefRep1, `4_Cuentas_General_${processedData.fechaCorteDmy}`, 'rep1')}
                          disabled={capturingSection === 'rep1'}
                          className={`text-xs px-3 py-1.5 rounded-xl border flex items-center gap-1.5 font-bold transition-all shadow-2xs ${
                            copiedSection === 'rep1'
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                          title="Copiar tabla como imagen con diseño para pegar en WhatsApp, Teams o correo"
                        >
                          {capturingSection === 'rep1' ? (
                            <>
                              <RefreshCw size={13} className="animate-spin text-blue-600" />
                              <span>Generando imagen...</span>
                            </>
                          ) : copiedSection === 'rep1' ? (
                            <>
                              <Check size={13} className="text-white" />
                              <span>¡Imagen copiada!</span>
                            </>
                          ) : (
                            <>
                              <Camera size={13} className="text-blue-600" />
                              <span>Copiar imagen</span>
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => handleDownloadElementAsImage(tableRefRep1, `4_Cuentas_General_${processedData.fechaCorteDmy}`, 'rep1_dl')}
                          className="p-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 transition-all shadow-2xs"
                          title="Descargar imagen PNG de esta tabla"
                        >
                          <Download size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto w-full">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="bg-blue-900 text-white font-bold text-[11px] tracking-wider uppercase">
                            <th className="py-2.5 px-3 border-r border-blue-800 sticky left-0 bg-blue-900 z-10">Cuenta</th>
                            {processedData.rep1.stateCols.map(col => (
                              <th key={col} className="py-2.5 px-3 text-center border-r border-blue-800 whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                            <th className="py-2.5 px-3 text-right bg-blue-950">Total general</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {processedData.rep1.matrix.map((row, idx) => {
                            const isTotal = row['Cuenta'] === 'Total general';
                            return (
                              <tr 
                                key={idx}
                                className={isTotal 
                                  ? 'bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300' 
                                  : idx % 2 === 1 ? 'bg-slate-50/60 hover:bg-blue-50/40' : 'bg-white hover:bg-blue-50/40'
                                }
                              >
                                <td className={`py-2 px-3 font-semibold text-slate-800 border-r border-slate-200 sticky left-0 ${
                                  isTotal ? 'bg-slate-100' : idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'
                                }`}>
                                  {row['Cuenta']}
                                </td>
                                {processedData.rep1.stateCols.map(col => (
                                  <td key={col} className="py-2 px-3 text-center text-slate-600 border-r border-slate-100">
                                    {row[col] > 0 ? (
                                      <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${
                                        col === 'ENTREGADO' ? 'text-emerald-700 bg-emerald-50' :
                                        col === 'EN EL PUNTO' ? 'text-blue-700 bg-blue-50' :
                                        col === 'EN RUTA' ? 'text-amber-700 bg-amber-50' :
                                        'text-slate-700'
                                      }`}>
                                        {row[col]}
                                      </span>
                                    ) : (
                                      <span className="text-slate-300">0</span>
                                    )}
                                  </td>
                                ))}
                                <td className="py-2 px-3 text-right font-bold text-slate-900 bg-slate-50/50">
                                  {row['Total general']}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

              </div>

            </div>
          )}

          {/* Estado vacío cuando no hay datos en la pestaña de Matrices */}
          {!processedData && !isProcessing && (
            <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center max-w-2xl mx-auto my-6 shadow-xs">
              <div className="w-16 h-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto mb-4">
                <BarChart3 size={32} />
              </div>
              <h3 className="text-base font-black text-slate-800">No hay información de estatus disponible para hoy</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto mt-2 leading-relaxed">
                La información se reinicia automáticamente cada día a las 23:59 horas. Puedes cargar el archivo de operaciones en la pestaña <strong className="text-slate-700 font-semibold">"Carga de Información"</strong> para generar y visualizar las matrices y tarjetas de avance.
              </p>
              {syncError && (
                <div className="mt-4 max-w-md mx-auto p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  Error de sincronización: {syncError}
                </div>
              )}
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Button
                  onClick={() => manualSyncRef.current?.()}
                  disabled={isSyncing}
                  variant="outline"
                  className="border-slate-200 text-slate-700 hover:bg-slate-50 font-bold px-4 py-2.5 rounded-xl flex items-center gap-2 text-xs transition-all"
                >
                  <RefreshCw size={15} className={isSyncing ? 'animate-spin' : ''} />
                  <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar ahora'}</span>
                </Button>
                <Button
                  onClick={() => setMainTab('carga')}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-2.5 rounded-xl shadow-xs flex items-center gap-2 text-xs transition-all"
                >
                  <UploadCloud size={16} />
                  <span>Ir a Carga de Información</span>
                </Button>
              </div>
            </div>
          )}

        </div>
      )}

      {/* ========================================================================= */}
      {/* PESTAÑA 2: CARGA DE INFORMACIÓN (Subir Excel, Fecha de Corte, Procesar)     */}
      {/* ========================================================================= */}
      {mainTab === 'carga' && (
        <div className="space-y-5 animate-in fade-in duration-200">
          
          {/* Banner informativo si ya hay un estatus activo */}
          {processedData && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-emerald-50/90 border border-emerald-200 text-emerald-950 shadow-2xs">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 font-bold">
                  <CheckCircle2 size={22} />
                </div>
                <div>
                  <h4 className="text-sm font-black text-emerald-900">
                    Estatus diario activo cargado para el día {processedData.fechaCorteDmy}
                  </h4>
                  <p className="text-xs text-emerald-700 flex items-center gap-1.5 flex-wrap mt-0.5">
                    <span>{processedData.totalRegistros} registros consolidados (Día actual)</span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-800">
                      <Clock size={12} />
                      Última actualización: <strong>{formatUpdateTimestamp(remoteInfo?.savedAt) || 'Reciente'} hrs</strong>
                    </span>
                    <span>•</span>
                    <span>Publicado por <strong className="font-bold">{remoteInfo?.uploadedBy || 'Usuario'}</strong></span>
                  </p>
                </div>
              </div>
              <Button
                onClick={() => setMainTab('matrices')}
                className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold px-4 py-2 rounded-xl shrink-0 flex items-center gap-2 shadow-xs"
              >
                <BarChart3 size={15} />
                <span>Ver Reporte y Matrices</span>
              </Button>
            </div>
          )}

          {/* Formulario de Carga y Selección */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            
            {/* 1. Selector de Archivo Excel */}
            <div className="lg:col-span-2 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                    <UploadCloud size={17} className="text-blue-600" />
                    1. Selección de Archivo de Origen (.xlsx, .xls)
                  </h2>
                  {file && (
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Archivo cargado
                    </span>
                  )}
                </div>

                <div
                  onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all ${
                    isDragging
                      ? 'border-blue-500 bg-blue-50/50 scale-[0.99]'
                      : file
                      ? 'border-emerald-300 bg-emerald-50/20 hover:bg-emerald-50/40'
                      : 'border-slate-300 hover:border-blue-400 bg-slate-50 hover:bg-blue-50/30'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx, .xls, .xlsm"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0])}
                  />

                  <div className="flex flex-col items-center justify-center gap-2">
                    <div className={`w-14 h-14 rounded-2xl flex items-center justify-center ${
                      file ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'
                    }`}>
                      <FileSpreadsheet size={30} />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-800">
                        {file ? file.name : 'Haz clic o arrastra aquí tu archivo de operaciones'}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        {file 
                          ? `${(file.size / 1024 / 1024).toFixed(2)} MB • ${availableSheets.length} hojas operativas detectadas` 
                          : 'Soporta archivos de consolidación con pestañas Oxxo, Subway, Cantabria, Petrolera, MULTIRUTEO, etc.'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Hojas detectadas badge list */}
              {availableSheets.length > 0 && (
                <div className="mt-4 pt-4 border-t border-slate-100">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-2">
                    Pestañas identificadas en el archivo ({availableSheets.length}/{HOJAS_OBJETIVO.length}):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {HOJAS_OBJETIVO.map(sheetName => {
                      const exists = availableSheets.some(s => s.toLowerCase() === sheetName.toLowerCase());
                      return (
                        <span
                          key={sheetName}
                          className={`text-[11px] px-2.5 py-1 rounded-lg font-medium border flex items-center gap-1.5 ${
                            exists
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 font-bold'
                              : 'bg-slate-100 text-slate-400 border-slate-200 line-through opacity-60'
                          }`}
                        >
                          {exists && <Check size={12} className="text-emerald-600" />}
                          {sheetName}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* 2. Selector de Fecha de Corte y Acción */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col justify-between">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                    <Calendar size={17} className="text-blue-600" />
                    2. Fecha de Corte para Análisis
                  </h2>
                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                    ⚡ Optimizado: Día actual
                  </span>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Fecha de análisis (Formato DD-MM-YYYY):
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="DD-MM-YYYY (ej. 13-07-2026)"
                      value={fechaCorte}
                      onChange={(e) => setFechaCorte(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm font-semibold rounded-xl border border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-800 bg-white"
                    />
                    <Calendar size={16} className="absolute right-3.5 top-3.5 text-slate-400 pointer-events-none" />
                  </div>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Solo se cargan y procesan los datos del día para no saturar memoria RAM ni swap.
                  </p>
                </div>

                {/* Sugerencias de fechas encontradas en el archivo */}
                {availableDates.length > 0 && (
                  <div>
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                      Fechas recientes detectadas en el Excel:
                    </span>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
                      {availableDates.slice(0, 8).map(iso => {
                        const dmy = isoToDmy(iso);
                        const isSelected = fechaCorte === dmy;
                        return (
                          <button
                            key={iso}
                            onClick={() => setFechaCorte(dmy)}
                            className={`text-xs px-2.5 py-1 rounded-lg font-semibold transition-all border ${
                              isSelected
                                ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                            }`}
                          >
                            {dmy}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-4 mt-4 border-t border-slate-100">
                <Button
                  onClick={procesarReporte}
                  disabled={!workbook || isProcessing || !fechaCorte}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl shadow-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  {isProcessing ? (
                    <>
                      <RefreshCw size={17} className="animate-spin" />
                      <span>Procesando...</span>
                    </>
                  ) : (
                    <>
                      <BarChart3 size={17} />
                      <span>Procesar y Generar Reporte</span>
                    </>
                  )}
                </Button>
                <p className="text-[11px] text-slate-400 text-center mt-2">
                  Al procesar, se sincronizará automáticamente para todos los computadores.
                </p>
              </div>

            </div>

          </div>

        </div>
      )}

      {/* Modal Detalle Rutas no Cubiertas en Disponibilización */}
      {showUncoveredModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full border border-slate-200 overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in duration-200">
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center font-bold">
                  <AlertTriangle size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-800">
                    Rutas No Cubiertas en Disponibilización ({processedData?.fechaCorteDmy || fechaCorte})
                  </h3>
                  <p className="text-xs text-slate-500">
                    {effectiveDisp.noCubiertas} de {effectiveDisp.total} rutas tienen conductor, auxiliar o camión pendiente de asignación
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowUncoveredModal(false)}
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex items-center justify-center transition-all"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1">
              {effectiveDisp.rutasNoCubiertas.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-xs font-medium">
                  No hay rutas pendientes de cobertura.
                </div>
              ) : (
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 font-bold text-[11px] uppercase">
                      <th className="py-2.5 px-3 border-b border-slate-200">Ruta</th>
                      <th className="py-2.5 px-3 border-b border-slate-200">Destino / Cliente</th>
                      <th className="py-2.5 px-3 border-b border-slate-200">Conductor</th>
                      <th className="py-2.5 px-3 border-b border-slate-200">Auxiliar</th>
                      <th className="py-2.5 px-3 border-b border-slate-200">Camión</th>
                      {isSuperadmin && (
                        <th className="py-2.5 px-3 border-b border-slate-200 text-right">Acción</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {effectiveDisp.rutasNoCubiertas.map((r, i) => {
                      const auxDisplay = [r.aux1_name || r.auxiliar || r.auxiliar_name || r.aux1, r.aux2_name || r.aux2]
                        .map(v => String(v || '').trim())
                        .filter(v => v && v.toLowerCase() !== 'sin asignar')
                        .join(' / ');
                      return (
                        <tr key={r.routeKey || r.ruta || i} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-bold text-slate-800">
                            {r.ruta || `Ruta #${i + 1}`}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {r.cliente || r.servicio || '-'}
                          </td>
                          <td className="py-2.5 px-3">
                            {r.missingCond ? (
                              <span className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                                Sin Conductor
                              </span>
                            ) : (
                              <span className="text-slate-700 font-medium">{r.conductor_name || r.conductor}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {r.missingAux ? (
                              <span className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                                Sin Auxiliar
                              </span>
                            ) : (
                              <span className="text-slate-700 font-medium">{auxDisplay || '-'}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {r.missingCam ? (
                              <span className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                                Sin Camión
                              </span>
                            ) : (
                              <span className="text-slate-700 font-medium">{r.camion || r.patente}</span>
                            )}
                          </td>
                          {isSuperadmin && (
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleDismissUncoveredRoute(r, i)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors"
                                title="Quitar de Rutas No Cubiertas (Solo superadmin)"
                              >
                                <Trash2 size={12} />
                                <span>Quitar</span>
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end">
              <Button
                onClick={() => setShowUncoveredModal(false)}
                className="bg-slate-800 hover:bg-slate-900 text-white text-xs px-4 py-1.5 rounded-lg"
              >
                Cerrar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Detalle Tiendas con Redespacho */}
      {showRedespachosModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full border border-red-200 overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in duration-200">
            <div className="p-4 bg-red-50 border-b border-red-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-red-600 text-white flex items-center justify-center font-bold">
                  <AlertTriangle size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-red-900">
                    Tiendas con Redespacho ({processedData?.fechaCorteDmy || fechaCorte})
                  </h3>
                  <p className="text-xs text-red-700">
                    {(processedData?.redespachosList || []).length} registro(s) con estado REDESPACHO en el Excel
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowRedespachosModal(false)}
                className="w-8 h-8 rounded-lg text-red-400 hover:text-red-700 hover:bg-red-100 flex items-center justify-center transition-all"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 font-bold text-[11px] uppercase">
                    <th className="py-2.5 px-3 border-b border-slate-200">Cuenta</th>
                    <th className="py-2.5 px-3 border-b border-slate-200">Ruta</th>
                    <th className="py-2.5 px-3 border-b border-slate-200">Destino / Tienda</th>
                    <th className="py-2.5 px-3 border-b border-slate-200">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(processedData?.redespachosList || []).map((r, i) => (
                    <tr key={i} className="hover:bg-red-50/40">
                      <td className="py-2.5 px-3 font-bold text-slate-800">{r.cuenta || '-'}</td>
                      <td className="py-2.5 px-3 text-slate-600">{r.ruta || '-'}</td>
                      <td className="py-2.5 px-3 font-semibold text-slate-800">{r.destino || '-'}</td>
                      <td className="py-2.5 px-3">
                        <span className="text-[11px] font-bold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded">
                          {r.estado}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end">
              <Button
                onClick={() => setShowRedespachosModal(false)}
                className="bg-slate-800 hover:bg-slate-900 text-white text-xs px-4 py-1.5 rounded-lg"
              >
                Cerrar
              </Button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
