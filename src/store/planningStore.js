import { create } from 'zustand';
import { toast } from 'sonner';
import { supabase } from '../lib/supabase';
import PRELOADED_EXCEL_ROUTES from '../data/preloadedExcelRoutes.json';
import { 
  findOperationForRoute, 
  getOperacionName, 
  isFiveDigitRoute, 
  isAramarkFixedRoute, 
  isRedespachoCopecRoute,
  isGrupoCopecRoute,
  isOxxoHieloRoute,
  findCustomRouteRangeRule,
  resolveOperationByTransportistaAndOwner, 
  PETROLERAS_TRANSPORTISTAS 
} from '../data/operacionesMaster';
import { useStaffStore, isStaffExternal } from './staffStore';
import { scheduleDriveBackupForDate } from '../lib/googleDriveArchive';

// Cache invalidation version for cross-computer synchronization
const CURRENT_STORAGE_VERSION = 'v2026_11_18_prod_sync_v13';
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    const savedVer = localStorage.getItem('keylogistics_storage_version');
    if (savedVer !== CURRENT_STORAGE_VERSION) {
      console.warn(`[StorageSync] Storage version mismatch (${savedVer} vs ${CURRENT_STORAGE_VERSION}). Purging stale local cache.`);
      localStorage.removeItem('keylogistics_transmitted_assignments');
      localStorage.removeItem('keylogistics_saved_ruteo');
      localStorage.removeItem('keylogistics_saved_baseline');
      localStorage.removeItem('keylogistics_transformed_routes_v2');
      localStorage.setItem('keylogistics_storage_version', CURRENT_STORAGE_VERSION);
    }
  }
} catch (e) {
  console.warn('[StorageSync] Storage version check error:', e);
}

const PRELOADED_ROUTES_MAP = new Map();
(PRELOADED_EXCEL_ROUTES || []).forEach(r => {
  PRELOADED_ROUTES_MAP.set(String(r.ruta).trim(), r);
});

export const healParadasWithPreloaded = (routeNumber, currentParadas, fecha = '') => {
  // Si ya existen paradas reales (por ejemplo cargadas de Excel o guardadas en BD),
  // NUNCA deben sobrescribirse con las rutas de muestra predeterminadas.
  if (currentParadas && Array.isArray(currentParadas) && currentParadas.length > 0) {
    return currentParadas.map(p => ({
      ...p,
      ambiente: String(p.ambiente || 'S').trim().toUpperCase()
    }));
  }

  // Si no hay paradas pero la fecha no es la fecha demo '14-10-2026', devolver lista vacía o actual
  if (fecha && fecha !== '14-10-2026') {
    return currentParadas || [];
  }

  const cleanRuta = String(routeNumber || '').trim();
  const preloaded = PRELOADED_ROUTES_MAP.get(cleanRuta);

  if (preloaded && preloaded.paradas && preloaded.paradas.length > 0) {
    return JSON.parse(JSON.stringify(preloaded.paradas));
  }

  return (currentParadas || []).map(p => ({
    ...p,
    ambiente: String(p.ambiente || (cleanRuta === '1401' ? 'C' : 'S')).trim().toUpperCase()
  }));
};

// Helper to format/normalize date string to DD-MM-YYYY
export const normalizeDate = (rawDate) => {
  if (!rawDate) return '';
  if (rawDate instanceof Date) {
    if (isNaN(rawDate.getTime())) return '';
    const day = String(rawDate.getUTCDate()).padStart(2, '0');
    const month = String(rawDate.getUTCMonth() + 1).padStart(2, '0');
    const year = rawDate.getUTCFullYear();
    return `${day}-${month}-${year}`;
  }
  const str = String(rawDate).trim();

  // Excel serial number as string or number (e.g. 46323 or "46323" -> 28-10-2026)
  if (/^\d{5}(\.\d+)?$/.test(str) || (typeof rawDate === 'number' && rawDate > 30000 && rawDate < 65000)) {
    const num = typeof rawDate === 'number' ? rawDate : parseFloat(str);
    if (!isNaN(num) && num > 30000 && num < 65000) {
      const dateObj = new Date(Math.round((num - 25569) * 86400 * 1000));
      const day = String(dateObj.getUTCDate()).padStart(2, '0');
      const month = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
      const year = dateObj.getUTCFullYear();
      return `${day}-${month}-${year}`;
    }
  }

  if (typeof rawDate === 'string') {
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
      const parts = str.split('T')[0].split(' ')[0].split('-');
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(str)) {
      const parts = str.split(' ')[0].split(/[-/]/);
      return `${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[2]}`;
    }
    return str;
  }

  if (rawDate instanceof Date) {
    const day = String(rawDate.getDate()).padStart(2, '0');
    const month = String(rawDate.getMonth() + 1).padStart(2, '0');
    const year = rawDate.getFullYear();
    return `${day}-${month}-${year}`;
  }

  return str;
};

// Helper para convertir cualquier formato de fecha a timestamp numérico
export const parseDateStrToTimestamp = (s) => {
  if (!s) return 0;
  const norm = normalizeDate(s);
  const clean = String(norm || s).trim().split(' ')[0].split('T')[0];
  const parts = clean.split(/[-/]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      // YYYY-MM-DD
      return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getTime();
    } else {
      // DD-MM-YYYY
      return new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0])).getTime();
    }
  }
  const t = new Date(clean).getTime();
  return isNaN(t) ? 0 : t;
};

// Helper para ordenar fechas cronológicamente de más reciente a más antigua
// Normaliza automáticamente todas las fechas y elimina claves seriales numéricas (ej: 46309 -> 14-10-2026)
export const sortDatesDescending = (dates) => {
  if (!dates || !Array.isArray(dates)) return [];
  const normalizedSet = new Set();
  dates.forEach(d => {
    if (!d) return;
    const s = String(d).trim();
    if (s.startsWith('__') || s === 'Sin Fecha' || s === 'null' || s === 'undefined') return;
    const norm = normalizeDate(d);
    if (norm && !norm.startsWith('__') && norm !== 'Sin Fecha' && norm !== 'null' && norm !== 'undefined') {
      normalizedSet.add(norm);
    }
  });
  return Array.from(normalizedSet).sort((a, b) => parseDateStrToTimestamp(b) - parseDateStrToTimestamp(a));
};

// Helper para obtener la fecha más reciente como predeterminada (Requisito: siempre la más reciente como predeterminada)
export const getMostRecentDate = (dates, fallback = '28-10-2026') => {
  const sorted = sortDatesDescending(dates);
  return sorted[0] || fallback;
};

// Paradas de muestra basadas en los datos reales del usuario (Consolidadas por Sec + Ambiente)
const SAMPLE_PARADAS_1401 = [
  { secuencia: 1, ambiente: 'C', destino: '2653 - SBARRO MALL FLORIDA CENTER', direccion: 'AV. DEPARTAMENTAL 555', comuna: 'LA FLORIDA', horaIni: '800', horaFin: '1100', volumen: 0.32, peso: 140, cantCJ: 11 },
  { secuencia: 1, ambiente: 'R', destino: '2653 - SBARRO MALL FLORIDA CENTER', direccion: 'AV. DEPARTAMENTAL 555', comuna: 'LA FLORIDA', horaIni: '800', horaFin: '1100', volumen: 0.025, peso: 5, cantCJ: 5 }
];

const SAMPLE_PARADAS_1611 = [
  { secuencia: 1, ambiente: 'C', destino: 'BRESLER PLAZA SUR 2', direccion: 'AV. PRESIDENTE JORGE ALESSANDR', comuna: 'SAN BERNARDO', horaIni: '900', horaFin: '1100', volumen: 0.4397, peso: 257.328, cantCJ: 49 },
  { secuencia: 2, ambiente: 'C', destino: 'BRESLER 1 (PASEO SAN BERNARDO)', direccion: 'EYZAGUIRRE 650 LOCAL T 16', comuna: 'SAN BERNARDO', horaIni: '900', horaFin: '1130', volumen: 0.4017, peso: 229.075, cantCJ: 45 },
  { secuencia: 2, ambiente: 'R', destino: 'BRESLER 2 (PASEO SAN BERNARDO)', direccion: 'EYZAGUIRRE 650 LOCAL P 8', comuna: 'SAN BERNARDO', horaIni: '900', horaFin: '1130', volumen: 0.514, peso: 219.573, cantCJ: 44 },
  { secuencia: 3, ambiente: 'S', destino: 'SALA DE VENTAS SAN BERNARDO', direccion: 'AV LAS ACACIAS 1100', comuna: 'SAN BERNARDO', horaIni: '1000', horaFin: '1600', volumen: 0.2253, peso: 37.365, cantCJ: 24 },
  { secuencia: 4, ambiente: 'C', destino: 'BRESLER PLAZA TOBALABA', direccion: 'AV CAMILO HENRIQUEZ 3692', comuna: 'PUENTE ALTO', horaIni: '900', horaFin: '2000', volumen: 0.6263, peso: 358.275, cantCJ: 72 },
  { secuencia: 5, ambiente: 'C', destino: 'BRESLER PLAZA TOBALABA 2', direccion: 'AV. CAMILO HENRIQUEZ 3692 FC-2', comuna: 'PUENTE ALTO', horaIni: '900', horaFin: '1100', volumen: 0.3212, peso: 168.899, cantCJ: 33 },
  { secuencia: 5, ambiente: 'R', destino: 'SAN FRANCISCO PLAZA TOBALABA', direccion: 'AV. CAMILO HENRIQUEZ 3692 C-11', comuna: 'PUENTE ALTO', horaIni: '900', horaFin: '1100', volumen: 0.5119, peso: 256.747, cantCJ: 56 }
];

const SAMPLE_PARADAS_1612 = [
  { secuencia: 1, ambiente: 'C', destino: 'PAL MALL SPORT', direccion: 'LAS CONDES 13451 LOCAL AC11', comuna: 'LAS CONDES', horaIni: '800', horaFin: '1000', volumen: 0.2294, peso: 56.104, cantCJ: 36 },
  { secuencia: 2, ambiente: 'C', destino: 'SAN FRANCISCO PLAZA NORTE', direccion: 'AVENIDA AMÉRICA VESPUCIO N° 17', comuna: 'HUECHURABA', horaIni: '900', horaFin: '1100', volumen: 0.6462, peso: 337.407, cantCJ: 74 },
  { secuencia: 2, ambiente: 'R', destino: 'SAN FRANCISCO PLAZA NORTE 2', direccion: 'AVENIDA AMÉRICA VESPUCIO N° 17', comuna: 'HUECHURABA', horaIni: '900', horaFin: '1100', volumen: 0.9739, peso: 465.423, cantCJ: 94 },
  { secuencia: 3, ambiente: 'C', destino: 'BRESLER 1 (PLAZA NORTE)', direccion: 'AMERICO VESPUCIO 1737', comuna: 'HUECHURABA', horaIni: '900', horaFin: '1200', volumen: 0.3253, peso: 191.808, cantCJ: 36 },
  { secuencia: 4, ambiente: 'S', destino: 'PAL PLAZA NORTE', direccion: 'VESPUCIO 1737 LOCAL MP1038', comuna: 'HUECHURABA', horaIni: '800', horaFin: '1330', volumen: 0.4236, peso: 121.462, cantCJ: 63 },
  { secuencia: 5, ambiente: 'R', destino: 'ELR PLAZA NORTE', direccion: 'AV AMERICO VESPUCIO 1737', comuna: 'HUECHURABA', horaIni: '1100', horaFin: '1500', volumen: 0.8076, peso: 254.234, cantCJ: 81 },
  { secuencia: 6, ambiente: 'C', destino: 'CORY PANORAMICO', direccion: 'GUARDIA VIEJA 116 LOCAL 138', comuna: 'PROVIDENCIA', horaIni: '1000', horaFin: '1400', volumen: 0.1604, peso: 38.39, cantCJ: 16 }
];

const DEFAULT_SAMPLE_ASSIGNMENTS = {
  '14-10-2026': [
    {
      id: 'disp-sample-1401',
      fecha: '14-10-2026',
      conductor_name: 'AGUILERA BELTRAN SERGIO',
      conductor_rut: '15.432.890-1',
      aux1_name: '',
      aux1_rut: '',
      aux2_name: '',
      aux2_rut: '',
      camion: 'C288 (GKPT12)',
      tipo_equipo: 'Camión',
      rampla: '',
      n_vuelta: '1',
      tipo_servicio: 'Centralizado',
      ruta: '1401',
      cliente: 'RUTA SBARRO COPEC 01',
      referencia: '',
      locales: 1,
      m3: 0.345,
      peso: 145,
      cantCJ: 16,
      transportista: 'T288',
      paradas: SAMPLE_PARADAS_1401
    },
    {
      id: 'disp-sample-1611',
      fecha: '14-10-2026',
      conductor_name: 'AGUILERA BELTRAN SERGIO',
      conductor_rut: '15.432.890-1',
      aux1_name: '',
      aux1_rut: '',
      aux2_name: '',
      aux2_rut: '',
      camion: 'C288 (GKPT12)',
      tipo_equipo: 'Camión',
      rampla: '',
      n_vuelta: '1',
      tipo_servicio: 'Distribución',
      ruta: '1611',
      cliente: 'RUTA CANTABRIA 02',
      referencia: '',
      locales: 7,
      m3: 3.0401,
      peso: 1527.26,
      cantCJ: 323,
      transportista: 'T306',
      paradas: SAMPLE_PARADAS_1611
    },
    {
      id: 'disp-sample-1612',
      fecha: '14-10-2026',
      conductor_name: 'AGUILERA BELTRAN SERGIO',
      conductor_rut: '15.432.890-1',
      aux1_name: '',
      aux1_rut: '',
      aux2_name: '',
      aux2_rut: '',
      camion: 'C288 (GKPT12)',
      tipo_equipo: 'Camión',
      rampla: '',
      n_vuelta: '2',
      tipo_servicio: 'Distribución',
      ruta: '1612',
      cliente: 'RUTA CANTABRIA 03',
      referencia: '',
      locales: 7,
      m3: 3.5664,
      peso: 1464.83,
      cantCJ: 400,
      transportista: 'T312',
      paradas: SAMPLE_PARADAS_1612
    },
    {
      id: 'disp-sample-3304',
      fecha: '14-10-2026',
      conductor_name: '',
      conductor_rut: '',
      aux1_name: '',
      aux1_rut: '',
      aux2_name: '',
      aux2_rut: '',
      camion: '',
      tipo_equipo: '',
      rampla: '',
      n_vuelta: '1',
      tipo_servicio: 'Distribución',
      ruta: '3304',
      cliente: 'RUTA FAST FOOD -04',
      referencia: '',
      locales: 6,
      m3: 4.41,
      peso: 1085.33,
      cantCJ: 464,
      transportista: 'T300',
      paradas: healParadasWithPreloaded('3304', [])
    }
  ]
};

export const ensureRowTransportista = (row) => {
  if (!row) return 'T300';
  const customRule = findCustomRouteRangeRule(row.ruta);
  if (customRule && customRule.transportista) return customRule.transportista;
  if (isOxxoHieloRoute(row.ruta)) return 'T306';
  // 1. Extraer códigos Txxx reales desde las paradas de la ruta (preserva multi-transportista ej: T300, T307)
  if (row.paradas && Array.isArray(row.paradas) && row.paradas.length > 0) {
    const pCodes = [];
    row.paradas.forEach(p => {
      const m = String(p?.transportista || '').toUpperCase().match(/T\d{3}/g) || [];
      m.forEach(code => {
        if (!pCodes.includes(code)) pCodes.push(code);
      });
    });
    if (pCodes.length > 0) {
      return pCodes.join(', ');
    }
  }
  // 2. Si codigo_transportista o transportista contiene códigos Txxx, preservarlos
  const directCodes = String(row.codigo_transportista || row.transportista || '').toUpperCase().match(/T\d{3}/g) || [];
  if (directCodes.length > 0) {
    return Array.from(new Set(directCodes)).join(', ');
  }
  // 3. Buscar en catálogo maestro por número de ruta
  const master = findOperationForRoute(row.ruta);
  if (master && master.transportista) {
    return master.transportista;
  }
  if (row.transportista && String(row.transportista).trim() !== '' && String(row.transportista).trim() !== 'Sin Transportista') {
    return String(row.transportista).trim();
  }
  return 'T300';
};

// Helper para envolver cualquier promesa o thenable en un timeout estricto para evitar congelamientos en Supabase
export const withTimeout = (promise, ms = 35000) => {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout de conexión a la base de datos (${ms}ms)`)), ms);
  });
  return Promise.race([
    Promise.resolve(promise),
    timeoutPromise
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

export const getUncoveredRouteKey = (r, fallbackIdx = 0) => {
  const ruta = String(r?.ruta || '').trim();
  if (ruta) return ruta;
  const id = String(r?.id || '').trim();
  return id || `idx-${fallbackIdx}`;
};

const isRouteStartingWith6 = (r) => String(r?.ruta || '').trim().startsWith('6');

const isRouteExternalDotacion = (r, staffList = []) => {
  if (!r) return false;
  if ((r.tipo_dotacion || '').toLowerCase() === 'externo') return true;
  if (r.empresa_externa && String(r.empresa_externa).trim() !== '') return true;
  const condRut = String(r.conductor_rut || '').trim().toUpperCase();
  if (condRut.startsWith('EXT-') || condRut.startsWith('EXT')) return true;
  const condName = String(r.conductor_name || r.conductor || '').trim().toUpperCase();
  if (condName.includes('(EXT-') || condName.includes('EXTERNO') || condName.includes('(EXT)')) return true;

  if (Array.isArray(staffList) && staffList.length > 0) {
    const cleanRut = (val) => String(val || '').replace(/[^0-9kK]/g, '').toUpperCase();
    const targetRut = cleanRut(r.conductor_rut);
    const matched = staffList.find((s) => {
      if (targetRut && cleanRut(s.rut) === targetRut) return true;
      if (condName && String(s.name || '').trim().toUpperCase() === condName) return true;
      return false;
    });
    if (matched && isStaffExternal(matched)) return true;
  }
  return false;
};

export const computeDispMetricsSummary = (rows = [], dismissedRoutes = [], staffListParam = null) => {
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      total: 0,
      cubiertas: 0,
      noCubiertas: 0,
      pctCubiertas: 0,
      rutasNoCubiertas: [],
      hasData: false
    };
  }
  const staffList = Array.isArray(staffListParam)
    ? staffListParam
    : (useStaffStore.getState().staffList || []);
  const dismissedSet = new Set(
    (Array.isArray(dismissedRoutes) ? dismissedRoutes : []).map(k => String(k || '').trim()).filter(Boolean)
  );
  const isAssigned = (val) => {
    const clean = String(val || '').trim();
    return clean !== '' && clean.toLowerCase() !== 'sin asignar';
  };

  let cubiertasCount = 0;
  const noCubiertas = [];
  rows.forEach((r, idx) => {
    const hasCond = isAssigned(r.conductor_name || r.conductor);
    const hasAux = isAssigned(r.aux1_name || r.auxiliar || r.auxiliar_name || r.aux1) || isAssigned(r.aux2_name || r.aux2);
    const hasCam = isAssigned(r.camion || r.patente);
    const routeKey = getUncoveredRouteKey(r, idx);
    const isCoveredException = isRouteStartingWith6(r) || isRouteExternalDotacion(r, staffList);

    if ((hasCond && hasAux && hasCam) || isCoveredException || dismissedSet.has(routeKey)) {
      cubiertasCount++;
    } else {
      noCubiertas.push({
        routeKey,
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
        missingCond: !hasCond,
        missingAux: !hasAux,
        missingCam: !hasCam
      });
    }
  });
  return {
    total: rows.length,
    cubiertas: cubiertasCount,
    noCubiertas: noCubiertas.length,
    pctCubiertas: (cubiertasCount / rows.length) * 100,
    rutasNoCubiertas: noCubiertas,
    hasData: true
  };
};

// Sincroniza automáticamente las métricas de Rutas Cubiertas / No Cubiertas dentro de __estatus_diario__
// cada vez que se modifica la Disponibilización de la fecha activa
export const syncDispMetricsToEstatusDiario = async (cleanFecha, sanitizedRows) => {
  try {
    if (!cleanFecha || !Array.isArray(sanitizedRows)) return;
    const { data, error } = await supabase
      .from('planning_assignments')
      .select('*')
      .eq('fecha', '__estatus_diario__')
      .maybeSingle();

    if (error || !data || !data.assignments) return;
    const currentRecord = data.assignments;
    const recFecha = normalizeDate(currentRecord.fechaCorte || currentRecord.processedData?.fechaCorteDmy || '');
    if (recFecha && recFecha !== cleanFecha) return;

    const dismissedRoutes = Array.isArray(currentRecord.dismissedUncoveredRoutes)
      ? currentRecord.dismissedUncoveredRoutes
      : [];
    const newDispMetrics = computeDispMetricsSummary(sanitizedRows, dismissedRoutes);
    const nowIso = new Date().toISOString();
    const updatedRecord = {
      ...currentRecord,
      dispMetrics: newDispMetrics,
      savedAt: nowIso
    };

    await supabase
      .from('planning_assignments')
      .upsert({
        fecha: '__estatus_diario__',
        assignments: updatedRecord,
        updated_at: nowIso
      }, { onConflict: 'fecha' });
  } catch (e) {
    console.warn('[Supabase] Error sincronizando dispMetrics con Estatus Diario:', e);
  }
};

export const persistAssignmentsToDb = async (fecha, assignments, silent = false) => {
  try {
    if (!fecha || !assignments) return false;
    const cleanFecha = normalizeDate(fecha) || fecha;
    if (!cleanFecha || cleanFecha.startsWith('__') || cleanFecha === 'Sin Fecha') return false;

    // Sanitizar datos para asegurar serialización JSON limpia sin referencias circulares ni campos inválidos
    const sanitized = JSON.parse(JSON.stringify(assignments));

    // Notificar inmediatamente en la misma sesión de navegador (ej. Estatus Diario)
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('disponibilizacion-updated', {
          detail: { fecha: cleanFecha, assignments: sanitized }
        }));
      } catch (e) {}
    }

    const { error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .upsert({
          fecha: cleanFecha,
          assignments: sanitized,
          updated_at: new Date().toISOString()
        }, { onConflict: 'fecha' }),
      25000
    );
    if (error) {
      console.warn(`[Supabase] Error guardando asignaciones para fecha ${cleanFecha}:`, error);
      if (!silent) {
        toast.error(`Error guardando en la nube (${cleanFecha}): ${error.message || 'Error en servidor'}`);
      }
      return false;
    }

    // Actualizar en segundo plano el resumen de Rutas No Cubiertas en __estatus_diario__
    syncDispMetricsToEstatusDiario(cleanFecha, sanitized);

    // Respaldar automáticamente Disponibilización en Google Drive (diferido y combinado con otros datos del día)
    if (Array.isArray(sanitized) && sanitized.length > 0) {
      scheduleDriveBackupForDate(cleanFecha, { assignments: sanitized });
    }

    return true;
  } catch (e) {
    console.warn('[Supabase] Excepción guardando asignaciones:', e);
    if (!silent) {
      toast.warning(`Sin respuesta de la nube (${fecha}). Se guardó localmente en este equipo.`);
    }
    return false;
  }
};

export const persistRuteoOverridesToDb = async (overrides) => {
  try {
    if (!overrides) return false;
    const { error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .upsert({
          fecha: '__ruteo_overrides__',
          assignments: overrides,
          updated_at: new Date().toISOString()
        }, { onConflict: 'fecha' }),
      25000
    );
    if (error) {
      console.warn('[Supabase] Error guardando overrides de ruteo:', error);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[Supabase] Excepción guardando overrides de ruteo:', e);
    return false;
  }
};

export const persistHistoryToDb = async (historyList) => {
  try {
    if (!historyList) return false;
    const { error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .upsert({
          fecha: '__saved_history__',
          assignments: historyList,
          updated_at: new Date().toISOString()
        }, { onConflict: 'fecha' }),
      25000
    );
    if (error) {
      console.warn('[Supabase] Error guardando histórico:', error);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[Supabase] Excepción guardando histórico:', e);
    return false;
  }
};

export const persistChangeHistoryToDb = async (changeList) => {
  try {
    if (!changeList) return false;
    const { error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .upsert({
          fecha: '__change_history__',
          assignments: changeList,
          updated_at: new Date().toISOString()
        }, { onConflict: 'fecha' }),
      25000
    );
    if (error) {
      console.warn('[Supabase] Error guardando change history:', error);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[Supabase] Excepción guardando change history:', e);
    return false;
  }
};

// Sincronizar automáticamente la disponibilización con el módulo de Asistencia
// Requisito 1: Si un Conductor o Auxiliar tiene Ruta en esa fecha, asignar como "Trabajado"
export const syncDisponibilizacionToAttendance = async (fecha, assignments) => {
  try {
    if (!fecha || !assignments || assignments.length === 0) return;

    // Normalizar fecha DD-MM-YYYY a YYYY-MM-DD para tabla attendance
    let yyyyMmDd = '';
    const norm = normalizeDate(fecha);
    const parts = norm.split('-');
    if (parts.length === 3) {
      yyyyMmDd = `${parts[2]}-${parts[1]}-${parts[0]}`;
    } else {
      return;
    }

    // Obtener lista de personal
    let staffList = useStaffStore.getState().staffList || [];
    if (staffList.length === 0) {
      staffList = await useStaffStore.getState().fetchStaff();
    }
    if (!staffList || staffList.length === 0) return;

    const cleanRut = (r) => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase();
    const cleanName = (n) => String(n || '').trim().toUpperCase();

    // Identificar conductores y auxiliares que tienen una ruta asignada
    const workedStaffIds = new Set();

    assignments.forEach(r => {
      // Solo si tiene ruta válida
      if (!r.ruta) return;

      const condRut = cleanRut(r.conductor_rut);
      const condName = cleanName(r.conductor_name);
      const aux1Rut = cleanRut(r.aux1_rut);
      const aux1Name = cleanName(r.aux1_name);
      const aux2Rut = cleanRut(r.aux2_rut);
      const aux2Name = cleanName(r.aux2_name);

      staffList.forEach(s => {
        const sRut = cleanRut(s.rut);
        const sName = cleanName(s.name);

        if ((condRut && sRut === condRut) || (condName && sName === condName)) {
          workedStaffIds.add(s.id);
        }
        if ((aux1Rut && sRut === aux1Rut) || (aux1Name && sName === aux1Name)) {
          workedStaffIds.add(s.id);
        }
        if ((aux2Rut && sRut === aux2Rut) || (aux2Name && sName === aux2Name)) {
          workedStaffIds.add(s.id);
        }
      });
    });

    if (workedStaffIds.size === 0) return;

    // Obtener registros existentes para no sobrescribir estados protegidos (Licencias, Vacaciones)
    const { data: existingRecords } = await supabase
      .from('attendance')
      .select('staff_id, service_type')
      .eq('date', yyyyMmDd);

    const protectedStatuses = ['Vacaciones', 'Licencia', 'Ausente', 'Permiso con goce', 'Permiso sin goce', 'Baja'];
    const recordsToUpsert = [];

    workedStaffIds.forEach(staffId => {
      const existing = (existingRecords || []).find(e => e.staff_id === staffId);
      if (existing && protectedStatuses.includes(existing.service_type)) {
        // Respetar estado protegido existente
        return;
      }
      recordsToUpsert.push({
        staff_id: staffId,
        date: yyyyMmDd,
        service_type: 'Trabajado'
      });
    });

    if (recordsToUpsert.length > 0) {
      await supabase
        .from('attendance')
        .upsert(recordsToUpsert, { onConflict: 'staff_id,date' });
      console.log(`[AsistenciaSync] Sincronizados ${recordsToUpsert.length} registros como "Trabajado" para el ${fecha}`);
    }
  } catch (err) {
    console.warn('[AsistenciaSync] Error sincronizando asistencia:', err);
  }
};

export const persistTransformedRoutesToDb = async (transformedRoutes, meta = {}) => {
  try {
    if (!transformedRoutes || !Array.isArray(transformedRoutes)) return false;
    const payload = {
      routes: transformedRoutes,
      meta: {
        ...meta,
        updated_at: new Date().toISOString()
      }
    };
    const { error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .upsert({
          fecha: '__transformed_routes__',
          assignments: payload,
          updated_at: new Date().toISOString()
        }, { onConflict: 'fecha' }),
      25000
    );
    if (error) {
      console.warn('[Supabase] Error guardando transformedRoutes:', error);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[Supabase] Excepción guardando transformedRoutes:', e);
    return false;
  }
};

export const fetchPlanningStateFromDb = async () => {
  try {
    // 1. Consultar primero solo las claves disponibles (~1.5 KB) para evitar descargar >7 MB de historial antiguo
    const { data: keysData, error: keysError } = await withTimeout(
      supabase
        .from('planning_assignments')
        .select('fecha')
        .neq('fecha', '__saved_history__')
        .neq('fecha', '__change_history__')
        .not('fecha', 'like', '__pago_%'),
      25000
    );
    if (keysError) {
      console.warn('Error leyendo claves de planning_assignments:', keysError);
      return null;
    }

    const allKeys = (keysData || []).map(k => k.fecha).filter(Boolean);
    if (allKeys.length === 0) return null;

    const neededInternalKeys = new Set(['__ruteo_overrides__', '__transformed_routes__']);
    const internalKeys = allKeys.filter(k => neededInternalKeys.has(k));
    const availableDateKeys = Array.from(new Set(
      allKeys
        .filter(k => !k.startsWith('__') && k !== 'Sin Fecha')
        .map(k => normalizeDate(k) || k)
    )).sort((a, b) => parseDmyTimestamp(b) - parseDmyTimestamp(a));

    const recentDateKeys = allKeys
      .filter(k => !k.startsWith('__') && k !== 'Sin Fecha')
      .sort((a, b) => parseDmyTimestamp(b) - parseDmyTimestamp(a))
      .slice(0, 12);

    const targetKeys = Array.from(new Set([...internalKeys, ...recentDateKeys]));

    const { data, error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .select('fecha, assignments')
        .in('fecha', targetKeys),
      25000
    );
    if (error) {
      console.warn('Error leyendo planning_assignments:', error);
      return null;
    }
    if (data && data.length > 0) {
      const assignmentsMap = {};
      let ruteoOverridesFromDb = null;
      let historyListFromDb = null;
      let changeHistoryListFromDb = null;
      let transformedRoutesFromDb = null;
      let transformedRoutesMeta = null;

      data.forEach(item => {
        if (!item.fecha || !item.assignments) return;

        if (item.fecha === '__ruteo_overrides__') {
          ruteoOverridesFromDb = item.assignments;
        } else if (item.fecha === '__saved_history__') {
          historyListFromDb = item.assignments;
        } else if (item.fecha === '__change_history__') {
          changeHistoryListFromDb = item.assignments;
        } else if (item.fecha === '__transformed_routes__') {
          if (Array.isArray(item.assignments)) {
            transformedRoutesFromDb = item.assignments.filter(r => !isFiveDigitRoute(r?.ruta));
          } else if (item.assignments && Array.isArray(item.assignments.routes)) {
            transformedRoutesFromDb = item.assignments.routes.filter(r => !isFiveDigitRoute(r?.ruta));
            transformedRoutesMeta = item.assignments.meta || null;
          }
        } else if (item.fecha.startsWith('__')) {
          // Claves internas (ej: __user_permissions__)
        } else if (Array.isArray(item.assignments)) {
          assignmentsMap[item.fecha] = item.assignments.map(r => ({
            ...r,
            transportista: ensureRowTransportista(r),
            paradas: healParadasWithPreloaded(r.ruta, r.paradas, item.fecha)
          }));
        }
      });

      return {
        assignmentsMap,
        availableDateKeys,
        ruteoOverridesFromDb,
        historyListFromDb,
        changeHistoryListFromDb,
        transformedRoutesFromDb,
        transformedRoutesMeta
      };
    }
  } catch (e) {
    console.warn('Error obteniendo estado de planning desde Supabase:', e);
    return null;
  }
  return null;
};

export const fetchAssignmentsFromDb = async () => {
  const state = await fetchPlanningStateFromDb();
  return state?.assignmentsMap || null;
};

export const fetchHistoricalSnapshotsFromDb = async () => {
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .select('assignments')
        .eq('fecha', '__saved_history__')
        .maybeSingle(),
      25000
    );
    if (error || !data) return null;
    return data.assignments || [];
  } catch (e) {
    console.warn('Error fetching historical snapshots on-demand:', e);
    return null;
  }
};

export const fetchChangeHistoryFromDb = async () => {
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('planning_assignments')
        .select('assignments')
        .eq('fecha', '__change_history__')
        .maybeSingle(),
      25000
    );
    if (error || !data) return null;
    return data.assignments || [];
  } catch (e) {
    console.warn('Error fetching change history on-demand:', e);
    return null;
  }
};

const loadPersistedAssignments = () => {
  try {
    const saved = localStorage.getItem('keylogistics_transmitted_assignments');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Object.keys(parsed).length > 0) {
        const normalizedMap = {};
        Object.keys(parsed).forEach(dateKey => {
          const cleanKey = normalizeDate(dateKey) || dateKey;
          if (!cleanKey || cleanKey.startsWith('__') || cleanKey === 'Sin Fecha') return;
          const mappedRows = (parsed[dateKey] || []).map(r => ({
            ...r,
            fecha: cleanKey,
            transportista: ensureRowTransportista(r),
            paradas: healParadasWithPreloaded(r.ruta, r.paradas, cleanKey)
          }));
          if (!normalizedMap[cleanKey]) {
            normalizedMap[cleanKey] = [];
          }
          mappedRows.forEach(row => {
            const exists = normalizedMap[cleanKey].some(x => String(x.ruta).trim() === String(row.ruta).trim());
            if (!exists) {
              normalizedMap[cleanKey].push(row);
            }
          });
        });
        if (Object.keys(normalizedMap).length > 0) {
          return normalizedMap;
        }
      }
    }
    return DEFAULT_SAMPLE_ASSIGNMENTS;
  } catch (e) {
    console.error('Error loading transmitted assignments from localStorage:', e);
    return DEFAULT_SAMPLE_ASSIGNMENTS;
  }
};

// Helper para ordenar fechas DD-MM-YYYY descendente (más recientes primero)
const parseDmyTimestamp = (fechaStr) => {
  if (!fechaStr || typeof fechaStr !== 'string') return 0;
  const m = fechaStr.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return 0;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
};

export const persistAssignments = (data) => {
  try {
    localStorage.setItem('keylogistics_transmitted_assignments', JSON.stringify(data));
    return true;
  } catch (e) {
    // Si supera el límite de 5MB de localStorage, conservar solo las 10 fechas más recientes
    try {
      const sortedDates = Object.keys(data || {})
        .filter(k => k && !k.startsWith('__') && k !== 'Sin Fecha')
        .sort((a, b) => parseDmyTimestamp(b) - parseDmyTimestamp(a))
        .slice(0, 10);
      const pruned = {};
      sortedDates.forEach(k => { pruned[k] = data[k]; });
      localStorage.setItem('keylogistics_transmitted_assignments', JSON.stringify(pruned));
      console.warn('[Storage] localStorage lleno: se conservaron las 10 fechas más recientes en caché local.');
      return true;
    } catch (e2) {
      console.error('Error saving transmitted assignments to localStorage:', e2);
      return false;
    }
  }
};

const loadPersistedSavedRuteo = () => {
  try {
    const saved = localStorage.getItem('keylogistics_saved_ruteo');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Object.keys(parsed).length > 0) {
        const normalizedMap = {};
        Object.keys(parsed).forEach(dateKey => {
          const cleanKey = normalizeDate(dateKey) || dateKey;
          if (!cleanKey || cleanKey.startsWith('__') || cleanKey === 'Sin Fecha') return;
          const mappedRows = (parsed[dateKey] || []).map(r => ({
            ...r,
            fecha: cleanKey,
            transportista: ensureRowTransportista(r),
            paradas: healParadasWithPreloaded(r.ruta, r.paradas, cleanKey)
          }));
          if (!normalizedMap[cleanKey]) {
            normalizedMap[cleanKey] = [];
          }
          mappedRows.forEach(row => {
            const exists = normalizedMap[cleanKey].some(x => String(x.ruta).trim() === String(row.ruta).trim());
            if (!exists) {
              normalizedMap[cleanKey].push(row);
            }
          });
        });
        if (Object.keys(normalizedMap).length > 0) {
          return normalizedMap;
        }
      }
    }
    return DEFAULT_SAMPLE_ASSIGNMENTS;
  } catch (e) {
    console.error('Error loading saved ruteo from localStorage:', e);
    return DEFAULT_SAMPLE_ASSIGNMENTS;
  }
};

const persistSavedRuteo = (data) => {
  try {
    localStorage.setItem('keylogistics_saved_ruteo', JSON.stringify(data));
  } catch (e) {
    console.error('Error saving ruteo to localStorage:', e);
  }
};

const loadPersistedSavedBaseline = () => {
  try {
    const saved = localStorage.getItem('keylogistics_saved_baseline');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Object.keys(parsed).length > 0) {
        const normalizedMap = {};
        Object.keys(parsed).forEach(dateKey => {
          const cleanKey = normalizeDate(dateKey) || dateKey;
          if (!cleanKey || cleanKey.startsWith('__') || cleanKey === 'Sin Fecha') return;
          normalizedMap[cleanKey] = parsed[dateKey];
        });
        if (Object.keys(normalizedMap).length > 0) return normalizedMap;
      }
    }
    return JSON.parse(JSON.stringify(DEFAULT_SAMPLE_ASSIGNMENTS));
  } catch (e) {
    console.error('Error loading saved baseline from localStorage:', e);
    return JSON.parse(JSON.stringify(DEFAULT_SAMPLE_ASSIGNMENTS));
  }
};

const persistSavedBaseline = (data) => {
  try {
    localStorage.setItem('keylogistics_saved_baseline', JSON.stringify(data));
  } catch (e) {
    console.error('Error saving baseline to localStorage:', e);
  }
};

const persistHistory = (data) => {
  try {
    localStorage.setItem('keylogistics_saved_history_list', JSON.stringify(data));
    persistHistoryToDb(data);
  } catch (e) {
    console.error('Error saving history to localStorage:', e);
  }
};

const syncHistoryAndSavedForDate = (state, fecha, updatedRows) => {
  const clonedRows = JSON.parse(JSON.stringify(updatedRows || [])).map(r => ({
    ...r,
    transportista: ensureRowTransportista(r)
  }));
  const updatedSaved = {
    ...(state.savedRuteoByDate || {}),
    [fecha]: clonedRows
  };
  const totalServicios = clonedRows.length;
  const totalM3 = clonedRows.reduce((acc, r) => acc + (parseFloat(r.m3) || 0), 0).toFixed(2);
  const totalLocales = clonedRows.reduce((acc, r) => acc + (parseInt(r.locales, 10) || 0), 0);
  const totalPeso = clonedRows.reduce((acc, r) => acc + (parseFloat(r.peso) || 0), 0).toFixed(2);
  const totalCajas = clonedRows.reduce((acc, r) => acc + (parseInt(r.cantCJ, 10) || 0), 0);

  const historyEntry = {
    id: `hist-${fecha}-${Date.now()}`,
    fecha,
    savedAt: new Date().toLocaleString('es-CL'),
    totalServicios,
    totalM3,
    totalLocales,
    totalPeso,
    totalCajas,
    rows: clonedRows
  };

  const filteredHistory = (state.savedHistoryList || []).filter(h => h.fecha !== fecha);
  const updatedHistory = [historyEntry, ...filteredHistory];

  persistSavedRuteo(updatedSaved);
  persistHistory(updatedHistory);

  return {
    savedRuteoByDate: updatedSaved,
    savedHistoryList: updatedHistory
  };
};

const loadPersistedHistory = () => {
  try {
    const saved = localStorage.getItem('keylogistics_saved_history_list');
    if (saved) {
      const parsed = JSON.parse(saved);
      return parsed.map(h => ({
        ...h,
        rows: (h.rows || []).map(r => ({
          ...r,
          transportista: ensureRowTransportista(r),
          paradas: healParadasWithPreloaded(r.ruta, r.paradas, h.fecha)
        }))
      }));
    }
    return [];
  } catch (e) {
    console.error('Error loading history from localStorage:', e);
    return [];
  }
};

const SAMPLE_CHANGE_HISTORY = [
  {
    id: 'ch-sample-1',
    fechaPlanificacion: '14-10-2026',
    fechaHoraModificacion: '14-10-2026 15:30:12',
    horaAntigua: '14-10-2026 09:15:00',
    horaModificada: '14-10-2026 15:30:12',
    usuario: 'Hernán Soto',
    ruta: '1611',
    destino: 'RUTA CANTABRIA 02',
    conductorAntiguo: 'Sin Asignar',
    conductorModificado: 'AGUILERA BELTRAN SERGIO',
    auxiliarAntiguo: 'Sin Asignar',
    auxiliarModificado: 'ABARCA LEIVA RICARDO ANTONIO',
    camionAntiguo: 'Sin Asignar',
    camionModificado: 'C288 (GKPT12)',
    vueltaAntigua: 'Sin Vuelta',
    vueltaModificada: 'Vuelta 1'
  },
  {
    id: 'ch-sample-2',
    fechaPlanificacion: '14-10-2026',
    fechaHoraModificacion: '14-10-2026 16:10:45',
    horaAntigua: '14-10-2026 15:30:12',
    horaModificada: '14-10-2026 16:10:45',
    usuario: 'Hernán Soto',
    ruta: '1612',
    destino: 'RUTA CANTABRIA 03',
    conductorAntiguo: 'Sin Asignar',
    conductorModificado: 'AGUILERA BELTRAN SERGIO',
    auxiliarAntiguo: 'Sin Asignar',
    auxiliarModificado: 'Sin Asignar',
    camionAntiguo: 'Sin Asignar',
    camionModificado: 'C288 (GKPT12)',
    vueltaAntigua: 'Sin Vuelta',
    vueltaModificada: 'Vuelta 2'
  }
];

export const loadPersistedChangeHistory = () => {
  try {
    const saved = localStorage.getItem('keylogistics_change_history');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    return SAMPLE_CHANGE_HISTORY;
  } catch (e) {
    console.error('Error loading change history from localStorage:', e);
    return SAMPLE_CHANGE_HISTORY;
  }
};

export const persistChangeHistory = (data) => {
  try {
    localStorage.setItem('keylogistics_change_history', JSON.stringify(data));
    persistChangeHistoryToDb(data);
  } catch (e) {
    console.error('Error saving change history to localStorage:', e);
  }
};

export const loadPersistedRuteoOverrides = () => {
  try {
    const saved = localStorage.getItem('keylogistics_ruteo_overrides_v1');
    if (saved) return JSON.parse(saved);
    return {};
  } catch (e) {
    console.error('Error loading ruteo overrides from localStorage:', e);
    return {};
  }
};

export const persistRuteoOverrides = (data) => {
  try {
    localStorage.setItem('keylogistics_ruteo_overrides_v1', JSON.stringify(data));
    persistRuteoOverridesToDb(data);
  } catch (e) {
    console.error('Error saving ruteo overrides to localStorage:', e);
  }
};

const loadPersistedPendingSyncDates = () => {
  try {
    const saved = localStorage.getItem('keylogistics_pending_sync_dates_v1');
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
};

const persistPendingSyncDates = (dates) => {
  try {
    localStorage.setItem('keylogistics_pending_sync_dates_v1', JSON.stringify(dates || []));
  } catch (e) {}
};

const createInitialTransformedRoutes = () => {
  if (PRELOADED_EXCEL_ROUTES && PRELOADED_EXCEL_ROUTES.length > 0) {
    return PRELOADED_EXCEL_ROUTES;
  }
  return [
    {
      id: 'trans-1401-sample',
      ruta: '1401',
      nombreRuta: 'RUTA SBARRO COPEC 01',
      fecha: '14-10-2026',
      transportista: 'T311',
      recuentoDestino: 1,
      sumaVolumen: 0.345,
      sumaPeso: 145,
      sumaCantCJ: 16,
      paradas: SAMPLE_PARADAS_1401.map((p, idx) => ({ ...p, id: `1401-p-${idx}`, transportista: 'T311' })),
      isModified: false,
      isAperturada: false
    },
    {
      id: 'trans-1611-sample',
      ruta: '1611',
      nombreRuta: 'RUTA CANTABRIA 02',
      fecha: '14-10-2026',
      transportista: 'T405',
      recuentoDestino: 7,
      sumaVolumen: 3.0401,
      sumaPeso: 1527.26,
      sumaCantCJ: 323,
      paradas: SAMPLE_PARADAS_1611.map((p, idx) => ({ ...p, id: `1611-p-${idx}`, transportista: 'T405' })),
      isModified: false,
      isAperturada: false
    },
    {
      id: 'trans-1612-sample',
      ruta: '1612',
      nombreRuta: 'RUTA CANTABRIA 03',
      fecha: '14-10-2026',
      transportista: 'T405',
      recuentoDestino: 7,
      sumaVolumen: 3.5664,
      sumaPeso: 1464.83,
      sumaCantCJ: 400,
      paradas: SAMPLE_PARADAS_1612.map((p, idx) => ({ ...p, id: `1612-p-${idx}`, transportista: 'T405' })),
      isModified: false,
      isAperturada: false
    }
  ];
};

export const loadPersistedTransformedRoutes = () => {
  try {
    const saved = localStorage.getItem('keylogistics_transformed_routes_v2');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter(r => !isFiveDigitRoute(r?.ruta)).map(r => {
          const cleanFecha = normalizeDate(r.fecha) || r.fecha;
          const paradas = healParadasWithPreloaded(r.ruta, r.paradas, cleanFecha);
          const distinctAmbientes = Array.from(new Set(paradas.map(p => p.ambiente))).sort();
          return {
            ...r,
            fecha: cleanFecha,
            ambientes: distinctAmbientes.length > 0 ? distinctAmbientes : (r.ambientes || ['S']),
            paradas
          };
        });
      }
    }
    const baseRoutes = (PRELOADED_EXCEL_ROUTES && PRELOADED_EXCEL_ROUTES.length > 0 
      ? PRELOADED_EXCEL_ROUTES 
      : createInitialTransformedRoutes());
    return baseRoutes.map(r => ({
      ...r,
      fecha: normalizeDate(r.fecha) || r.fecha
    }));
  } catch (e) {
    console.error('Error loading transformed routes from localStorage:', e);
    return createInitialTransformedRoutes();
  }
};

export const persistTransformedRoutes = (data, meta = {}) => {
  try {
    localStorage.setItem('keylogistics_transformed_routes_v2', JSON.stringify(data));
    // Sincronizar asíncronamente con Supabase bajo la clave __transformed_routes__
    persistTransformedRoutesToDb(data, meta);
  } catch (e) {
    console.error('Error saving transformed routes to localStorage:', e);
  }
};

const _initialAssignments = loadPersistedAssignments();
const _initialSavedRuteo = loadPersistedSavedRuteo();

export const usePlanningStore = create((set, get) => ({
  // Raw data from Sheet1
  rawRows: [],
  fileName: '',
  uploadDate: null,

  // Transformed dynamic table (Hoja1 / Ruteo)
  transformedRoutes: loadPersistedTransformedRoutes(),
  isTransformed: true,

  // Transmitted data into Disponibilización: { [fecha]: Array<AssignmentRow> }
  transmittedAssignments: _initialAssignments,
  selectedDisponibilizarDate: getMostRecentDate(Object.keys(_initialAssignments || {}), '28-10-2026'),

  // Guardados definitivos de Disponibilización transmitidos a Ruteo: { [fecha]: Array<AssignmentRow> }
  savedRuteoByDate: _initialSavedRuteo,
  // Snapshot base para comparar modificaciones antes de guardar: { [fecha]: Array<AssignmentRow> }
  savedRuteoBaseline: loadPersistedSavedBaseline(),
  selectedRuteoDate: getMostRecentDate(Object.keys(_initialSavedRuteo || {}), '28-10-2026'),

  // Historial de guardados para "Histórico Disponibilización"
  savedHistoryList: loadPersistedHistory(),

  // Historial de cambios y auditoría para "Histórico de cambios" (Requisito 2)
  changeHistoryList: loadPersistedChangeHistory(),

  // Metadatos y modificaciones en el sub-menú Ruteo: { [fecha]: { [tripKey]: { turno, hora_cita, prioridad, destino_prioritario } } }
  ruteoOverrides: loadPersistedRuteoOverrides(),

  // Estado de sincronización en la nube (multi-computador)
  cloudSyncStatus: 'idle', // 'idle' | 'synced' | 'syncing' | 'offline' | 'error'
  pendingSyncDates: loadPersistedPendingSyncDates(),
  lastCloudSync: null,

  // Set Raw Rows imported from Excel Sheet1
  setRawRows: (rows, name = '') => {
    set({
      rawRows: rows,
      fileName: name,
      uploadDate: new Date().toISOString(),
      isTransformed: false,
      transformedRoutes: []
    });
  },

  // Transform raw Sheet1 data into the pivot/dynamic table format (Hoja1)
  transformRawRows: () => {
    const { rawRows } = get();
    if (!rawRows || rawRows.length === 0) {
      toast.error('No hay datos importados para transformar');
      return false;
    }

    try {
      const groups = new Map();

      rawRows.forEach((row, idx) => {
        const rutaRaw = row.Ruta || row.ruta || row['N° Ruta'] || row.RutaId || '';
        const ruta = String(rutaRaw).trim();
        if (!ruta) return;
        // Las rutas de 5 dígitos no se consideran en Ruteo ni en Briefing
        if (isFiveDigitRoute(ruta)) return;

        const nombreRuta = String(row['Nombre Ruta'] || row.nombre_ruta || row.NombreRuta || row.Cliente || '').trim();
        const destino = String(row.Destino || row.destino || '').trim();
        const direccion = String(row.Direccion || row.Dirección || row.direccion || '').trim();
        const comuna = String(row.Comuna || row.comuna || '').trim();
        const fechaRaw = row.Fecha || row.fecha || '';
        const fecha = normalizeDate(fechaRaw);

        const volumen = parseFloat(String(row.Volumen || row.volumen || 0).replace(',', '.')) || 0;
        const peso = parseFloat(String(row.Peso || row.peso || 0).replace(',', '.')) || 0;
        const cantCJ = parseFloat(String(row.cantCJ || row.cantcj || row.CantCJ || row.Cajas || 0).replace(',', '.')) || 0;
        const secuencia = row.Secuencia || row.secuencia || idx + 1;
        const ambiente = String(row.Ambiente || row.ambiente || row.Amb || 'S').trim().toUpperCase() || 'S';
        const horaIni = row.HoraIni || row.hora_ini || '';
        const horaFin = row.HoraFin || row.hora_fin || '';
        const horaIni2 = row.HoraIni2 || row.hora_ini2 || '';
        const horaFin2 = row.HoraFin2 || row.hora_fin2 || '';

        const transportista = String(row.Transportista || row.transportista || row.Transp || row.transport || '').trim().toUpperCase();
        const owner = String(row.Owner || row.owner || row.Propietario || '').trim().toUpperCase();
        const groupKey = String(ruta).trim();

        if (!groups.has(groupKey)) {
          groups.set(groupKey, {
            ruta,
            nombreRuta: nombreRuta || `Ruta ${ruta}`,
            fecha: fecha || 'Sin Fecha',
            transportistasSet: new Set(),
            ownersSet: new Set(),
            opsFromParadas: new Set(),
            destinosSet: new Set(),
            sumaVolumen: 0,
            sumaPeso: 0,
            sumaCantCJ: 0,
            paradasMap: new Map()
          });
        }

        const g = groups.get(groupKey);
        if (nombreRuta && (!g.nombreRuta || g.nombreRuta === `Ruta ${ruta}`)) {
          g.nombreRuta = nombreRuta;
        }
        if (destino) g.destinosSet.add(destino);
        if (transportista) g.transportistasSet.add(transportista);
        if (owner) g.ownersSet.add(owner);

        const rowOp = resolveOperationByTransportistaAndOwner({
          transportista,
          owner,
          ruta,
          fallbackName: nombreRuta
        });
        if (rowOp) g.opsFromParadas.add(rowOp);

        g.sumaVolumen += volumen;
        g.sumaPeso += peso;
        g.sumaCantCJ += cantCJ;
        if (!g.fecha || g.fecha === 'Sin Fecha') {
          if (fecha) g.fecha = fecha;
        }

        // Consolidación de paradas por Secuencia + Ambiente + Transportista:
        // Preserva el desglose exacto entre transportistas (ej: T300, T302, T312 en Petroleras o T313/T604 en Juan Valdez).
        const paradaKey = `${secuencia}:::${ambiente}:::${transportista}`;

        if (g.paradasMap.has(paradaKey)) {
          const p = g.paradasMap.get(paradaKey);
          p.volumen = Number((p.volumen + volumen).toFixed(4));
          p.peso = Number((p.peso + peso).toFixed(3));
          p.cantCJ = Math.round(p.cantCJ + cantCJ);
          if (!p.destino && destino) p.destino = destino;
          if (!p.direccion && direccion) p.direccion = direccion;
          if (!p.comuna && comuna) p.comuna = comuna;
          if (!p.horaIni && horaIni) p.horaIni = horaIni;
          if (!p.horaFin && horaFin) p.horaFin = horaFin;
          if (!p.horaIni2 && horaIni2) p.horaIni2 = horaIni2;
          if (!p.horaFin2 && horaFin2) p.horaFin2 = horaFin2;
          if (!p.transportista && transportista) p.transportista = transportista;
          if (!p.owner && owner) p.owner = owner;
        } else {
          g.paradasMap.set(paradaKey, {
            id: `${ruta}-s${secuencia}-${ambiente}-${transportista || 'T'}-${g.paradasMap.size}`,
            secuencia,
            ambiente,
            destino,
            direccion,
            comuna,
            horaIni,
            horaFin,
            horaIni2,
            horaFin2,
            cantCJ: Math.round(cantCJ),
            peso: Number(peso.toFixed(3)),
            volumen: Number(volumen.toFixed(4)),
            transportista,
            owner
          });
        }
      });

      const transformed = Array.from(groups.values()).map((g, index) => {
        const sortedParadas = Array.from(g.paradasMap.values()).sort((a, b) => {
          const numA = parseInt(a.secuencia, 10);
          const numB = parseInt(b.secuencia, 10);
          if (!isNaN(numA) && !isNaN(numB) && numA !== numB) return numA - numB;
          return String(a.ambiente).localeCompare(String(b.ambiente));
        });

        const ambientesSet = new Set(sortedParadas.map(p => p.ambiente));
        const transArray = Array.from(g.transportistasSet).filter(Boolean);
        const ownersArray = Array.from(g.ownersSet).filter(Boolean);

        const masterOp = findOperationForRoute(g.ruta);
        const resolvedDenom = masterOp?.denominacion || g.nombreRuta;

        // Preservar todos los transportistas presentes en el archivo de asignación diaria (ej: T300, T302, T312)
        // Para reglas del Mantenedor de rutas o 4840-4845 (Oxxo hielo), aplicar transportista y operación configurados
        const customRangeRule = findCustomRouteRangeRule(g.ruta);
        const resolvedTransp = customRangeRule?.transportista
          ? customRangeRule.transportista
          : isOxxoHieloRoute(g.ruta)
          ? 'T306'
          : (transArray.length > 0
            ? transArray.join(', ')
            : (masterOp?.transportista || 'Sin Transportista'));

        let resolvedOp = '';
        if (customRangeRule?.operacion) {
          resolvedOp = customRangeRule.operacion;
        } else if (isAramarkFixedRoute(g.ruta)) {
          resolvedOp = 'Centralizado';
        } else if (isRedespachoCopecRoute(g.ruta)) {
          resolvedOp = 'REDESPACHO';
        } else if (isGrupoCopecRoute(g.ruta)) {
          resolvedOp = 'Grupo copec';
        } else if (isOxxoHieloRoute(g.ruta)) {
          resolvedOp = 'Oxxo';
        } else if (
          ownersArray.includes('C31274') &&
          transArray.every(t => t === 'T313' || t === 'T604')
        ) {
          resolvedOp = 'Juan Valdez';
        } else if (
          transArray.length > 0 &&
          transArray.every(t => PETROLERAS_TRANSPORTISTAS.includes(t))
        ) {
          resolvedOp = 'PETROLERAS';
        } else if (g.opsFromParadas.size > 0) {
          resolvedOp = Array.from(g.opsFromParadas).join(' + ');
        } else {
          resolvedOp = masterOp?.operacion || getOperacionName(g.ruta, g.nombreRuta, resolvedTransp, ownersArray[0] || '');
        }

        return {
          id: `trans-${g.ruta}-${index}`,
          ruta: g.ruta,
          nombreRuta: resolvedDenom,
          operacion: resolvedOp,
          cliente: resolvedOp,
          denominacion: resolvedDenom,
          fecha: g.fecha,
          transportista: resolvedTransp,
          codigo_transportista: resolvedTransp,
          owner: ownersArray.join(', '),
          ambientes: Array.from(ambientesSet),
          recuentoDestino: g.destinosSet.size || (new Set(sortedParadas.map(p => p.destino)).size) || 1,
          sumaVolumen: Number(g.sumaVolumen.toFixed(4)),
          sumaPeso: Number(g.sumaPeso.toFixed(3)),
          sumaCantCJ: Math.round(g.sumaCantCJ),
          paradas: sortedParadas,
          isStandard4Digit: /^[1-9]\d{3}$/.test(g.ruta),
          isSpecialRoute: !/^[1-9]\d{3}$/.test(g.ruta)
        };
      });

      transformed.sort((a, b) => {
        const numA = parseInt(a.ruta, 10);
        const numB = parseInt(b.ruta, 10);
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
        return a.ruta.localeCompare(b.ruta);
      });

      persistTransformedRoutes(transformed);

      set({
        transformedRoutes: transformed,
        isTransformed: true
      });

      toast.success(`Transformación exitosa: ${transformed.length} rutas consolidadas`);
      return true;
    } catch (err) {
      console.error('Error al transformar datos:', err);
      toast.error('Error al transformar el archivo');
      return false;
    }
  },

  // Transmit from Ruteo to Disponibilización
  transmitToDisponibilizacion: async () => {
    const { transformedRoutes, transmittedAssignments, fileName } = get();

    if (!transformedRoutes || transformedRoutes.length === 0) {
      toast.error('No hay rutas transformadas para transmitir.');
      return false;
    }

    const newAssignmentsByDate = { ...transmittedAssignments };
    const touchedDates = new Set();
    let totalTransmitted = 0;

    transformedRoutes.forEach((route) => {
      const fecha = route.fecha || 'Sin Fecha';
      if (fecha && !fecha.startsWith('__') && fecha !== 'Sin Fecha') {
        touchedDates.add(fecha);
      }
      if (!newAssignmentsByDate[fecha]) {
        newAssignmentsByDate[fecha] = [];
      }

      const existingIdx = newAssignmentsByDate[fecha].findIndex(
        (a) => String(a.ruta).trim() === String(route.ruta).trim()
      );

      const opName = route.operacion || getOperacionName(route.ruta, route.nombreRuta);
      const denomName = route.denominacion || route.nombreRuta || `Ruta ${route.ruta}`;

      const assignmentRow = {
        id: `disp-${fecha}-${route.ruta}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        fecha: fecha,
        conductor_name: '',
        conductor_rut: '',
        aux1_name: '',
        aux1_rut: '',
        aux2_name: '',
        aux2_rut: '',
        camion: '',
        tipo_equipo: '',
        rampla: '',
        n_vuelta: '', // Vacía inicialmente, seleccionable del 1 al 8
        tipo_servicio: 'Centralizado',
        ruta: route.ruta,
        cliente: opName,
        operacion: opName,
        denominacion: denomName,
        transportista: route.transportista || ensureRowTransportista(route),
        referencia: '',
        locales: route.recuentoDestino,
        m3: route.sumaVolumen,
        peso: route.sumaPeso || 0,
        cantCJ: route.sumaCantCJ || 0,
        paradas: route.paradas || []
      };

      if (existingIdx >= 0) {
        const old = newAssignmentsByDate[fecha][existingIdx];
        newAssignmentsByDate[fecha][existingIdx] = {
          ...old,
          locales: route.recuentoDestino,
          m3: route.sumaVolumen,
          peso: route.sumaPeso || old.peso || 0,
          cantCJ: route.sumaCantCJ || old.cantCJ || 0,
          cliente: opName,
          operacion: opName,
          denominacion: denomName,
          transportista: route.transportista || old.transportista || ensureRowTransportista(route),
          paradas: (route.paradas && route.paradas.length > 0) ? route.paradas : (old.paradas || [])
        };
      } else {
        newAssignmentsByDate[fecha].push(assignmentRow);
      }

      totalTransmitted++;
    });

    // Guardar en localStorage y Supabase (solo las fechas modificadas en esta transmisión)
    persistAssignments(newAssignmentsByDate);
    await persistTransformedRoutesToDb(transformedRoutes, { fileName, date: transformedRoutes[0]?.fecha });
    await Promise.all(
      Array.from(touchedDates).map(f => persistAssignmentsToDb(f, newAssignmentsByDate[f]))
    );

    const dates = Object.keys(newAssignmentsByDate);
    const targetDate = transformedRoutes[0]?.fecha || dates[0] || '';

    const synced = syncHistoryAndSavedForDate(get(), targetDate, newAssignmentsByDate[targetDate] || []);

    const currentBaseline = get().savedRuteoBaseline || {};
    const updatedBaseline = { ...currentBaseline };
    if (!updatedBaseline[targetDate] || updatedBaseline[targetDate].length === 0) {
      updatedBaseline[targetDate] = JSON.parse(JSON.stringify(newAssignmentsByDate[targetDate] || []));
      persistSavedBaseline(updatedBaseline);
    }

    set({
      transmittedAssignments: newAssignmentsByDate,
      savedRuteoBaseline: updatedBaseline,
      selectedDisponibilizarDate: targetDate,
      ...synced
    });

    toast.success(`¡${totalTransmitted} rutas transmitidas a Disponibilización y guardadas en la nube exitosamente!`);
    return true;
  },

  // APERTURAR RUTA: Permite tomar paradas/filas completas de una ruta y moverlas a una nueva ruta con nueva numeración
  aperturarRuta: (sourceRouteId, newRouteNumber, newRouteName, newTransportista, selectedParadaIds, selectedAmbientes = []) => {
    const { transformedRoutes } = get();
    const cleanNewNumber = String(newRouteNumber || '').trim();
    if (!cleanNewNumber) {
      toast.error('Debes ingresar una numeración para la nueva ruta (Ej: 1611-B, 1700)');
      return false;
    }

    const sourceIndex = transformedRoutes.findIndex(r => r.id === sourceRouteId || String(r.ruta).trim() === String(sourceRouteId).trim());
    if (sourceIndex < 0) {
      toast.error('No se encontró la ruta de origen seleccionada');
      return false;
    }

    const source = transformedRoutes[sourceIndex];
    const sourceParadas = source.paradas || [];
    const idSet = new Set(selectedParadaIds.map(x => String(x)));

    // Separar paradas a mover y paradas que quedan usando ID único
    const movedParadas = [];
    const remainingParadas = [];

    sourceParadas.forEach((p, idx) => {
      const matchId = String(p.id || `${source.ruta}-${idx}`);

      if (idSet.has(matchId)) {
        movedParadas.push(p);
      } else {
        remainingParadas.push(p);
      }
    });

    if (movedParadas.length === 0) {
      toast.error('Debes seleccionar al menos una parada para mover a la nueva ruta');
      return false;
    }

    // Actualizar ruta origen
    const updatedSource = {
      ...source,
      paradas: remainingParadas,
      ambientes: Array.from(new Set(remainingParadas.map(p => p.ambiente))),
      recuentoDestino: new Set(remainingParadas.map(p => p.destino)).size,
      sumaVolumen: Number(remainingParadas.reduce((a, b) => a + (parseFloat(b.volumen) || 0), 0).toFixed(4)),
      sumaPeso: Number(remainingParadas.reduce((a, b) => a + (parseFloat(b.peso) || 0), 0).toFixed(2)),
      sumaCantCJ: Math.round(remainingParadas.reduce((a, b) => a + (parseFloat(b.cantCJ) || 0), 0)),
      isModified: true
    };

    // Crear la nueva ruta aperturada
    const routeAmbientes = selectedAmbientes && selectedAmbientes.length > 0 
      ? selectedAmbientes 
      : Array.from(new Set(movedParadas.map(p => p.ambiente)));

    const newRoute = {
      id: `trans-aperturada-${cleanNewNumber}-${Date.now()}`,
      ruta: cleanNewNumber,
      nombreRuta: String(newRouteName || '').trim() || `${source.nombreRuta} (Aperturada)`,
      fecha: source.fecha || '14-10-2026',
      transportista: String(newTransportista || '').trim() || source.transportista || 'T300',
      ambientes: routeAmbientes,
      recuentoDestino: new Set(movedParadas.map(p => p.destino)).size,
      sumaVolumen: Number(movedParadas.reduce((a, b) => a + (parseFloat(b.volumen) || 0), 0).toFixed(4)),
      sumaPeso: Number(movedParadas.reduce((a, b) => a + (parseFloat(b.peso) || 0), 0).toFixed(2)),
      sumaCantCJ: Math.round(movedParadas.reduce((a, b) => a + (parseFloat(b.cantCJ) || 0), 0)),
      paradas: movedParadas.map((p, pIdx) => ({
        ...p,
        id: `p-${cleanNewNumber}-${pIdx + 1}`,
        secuencia: p.secuencia || pIdx + 1
      })),
      isModified: true,
      isAperturada: true,
      parentRuta: source.ruta
    };

    const nextRoutes = [...transformedRoutes];
    nextRoutes[sourceIndex] = updatedSource;
    // Insertar la nueva ruta aperturada inmediatamente después
    nextRoutes.splice(sourceIndex + 1, 0, newRoute);

    persistTransformedRoutes(nextRoutes);
    set({ transformedRoutes: nextRoutes });

    toast.success(`¡Ruta ${cleanNewNumber} aperturada con éxito con ${movedParadas.length} parada(s)!`);
    return true;
  },

  // TRANSMITIR SOLO RUTAS ESPECÍFICAS O MODIFICADAS A DISPONIBILIZACIÓN
  // Mantiene intacto todo lo que ya fue asignado o modificado en las otras rutas de Disponibilización
  transmitSpecificRoutesToDisponibilizacion: async (routeIdsToTransmit) => {
    const { transformedRoutes, transmittedAssignments, fileName } = get();
    if (!routeIdsToTransmit || routeIdsToTransmit.length === 0) {
      toast.warning('No se indicaron rutas para transmitir.');
      return false;
    }

    const idsSet = new Set(routeIdsToTransmit.map(x => String(x).trim()));
    const targetRoutes = transformedRoutes.filter(r => idsSet.has(String(r.id).trim()) || idsSet.has(String(r.ruta).trim()));

    if (targetRoutes.length === 0) {
      toast.error('No se encontraron las rutas indicadas en la planificación.');
      return false;
    }

    const newAssignmentsByDate = JSON.parse(JSON.stringify(transmittedAssignments));
    const touchedDates = new Set();
    let totalUpdated = 0;
    let totalAdded = 0;

    targetRoutes.forEach((route) => {
      const fecha = route.fecha || 'Sin Fecha';
      if (fecha && !fecha.startsWith('__') && fecha !== 'Sin Fecha') {
        touchedDates.add(fecha);
      }
      if (!newAssignmentsByDate[fecha]) {
        newAssignmentsByDate[fecha] = [];
      }

      const existingIdx = newAssignmentsByDate[fecha].findIndex(
        (a) => String(a.ruta).trim() === String(route.ruta).trim()
      );

      if (existingIdx >= 0) {
        // Actualizar SOLO métricas y paradas, preservando conductor, chofer, camión, rampla y vuelta ya asignados
        const old = newAssignmentsByDate[fecha][existingIdx];
        const opName = route.operacion || getOperacionName(route.ruta, route.nombreRuta);
        const denomName = route.denominacion || route.nombreRuta || `Ruta ${route.ruta}`;
        newAssignmentsByDate[fecha][existingIdx] = {
          ...old,
          locales: route.recuentoDestino,
          m3: route.sumaVolumen,
          peso: route.sumaPeso || old.peso || 0,
          cantCJ: route.sumaCantCJ || old.cantCJ || 0,
          cliente: opName || old.cliente,
          operacion: opName || old.operacion,
          denominacion: denomName || old.denominacion,
          codigo_transportista: route.codigo_transportista || route.transportista || old.codigo_transportista || ensureRowTransportista(route),
          transportista: route.codigo_transportista || route.transportista || ensureRowTransportista(route),
          owner: route.owner || old.owner || '',
          paradas: (route.paradas && route.paradas.length > 0) ? route.paradas : (old.paradas || [])
        };
        totalUpdated++;
      } else {
        // Nueva ruta aperturada -> Crear registro en Disponibilización con campos de dotación y camión listos para asignar
        const assignmentRow = {
          id: `disp-${fecha}-${route.ruta}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          fecha: fecha,
          conductor_name: '',
          conductor_rut: '',
          aux1_name: '',
          aux1_rut: '',
          aux2_name: '',
          aux2_rut: '',
          camion: '',
          tipo_equipo: '',
          rampla: '',
          n_vuelta: '',
          tipo_servicio: 'Distribución',
          ruta: route.ruta,
          cliente: route.nombreRuta,
          codigo_transportista: route.codigo_transportista || route.transportista || ensureRowTransportista(route),
          transportista: route.codigo_transportista || route.transportista || ensureRowTransportista(route),
          owner: route.owner || '',
          referencia: route.isAperturada ? `Aperturada desde Ruta ${route.parentRuta || ''}` : '',
          locales: route.recuentoDestino,
          m3: route.sumaVolumen,
          peso: route.sumaPeso || 0,
          cantCJ: route.sumaCantCJ || 0,
          paradas: route.paradas || []
        };
        newAssignmentsByDate[fecha].push(assignmentRow);
        totalAdded++;
      }
    });

    // Marcar en transformedRoutes como no pendientes de transmisión
    const nextTransformed = transformedRoutes.map(r => {
      if (idsSet.has(String(r.id).trim()) || idsSet.has(String(r.ruta).trim())) {
        return { ...r, isModified: false, isTransmitted: true };
      }
      return r;
    });

    persistTransformedRoutes(nextTransformed, { fileName, date: nextTransformed[0]?.fecha });
    persistAssignments(newAssignmentsByDate);
    await Promise.all(
      Array.from(touchedDates).map(f => persistAssignmentsToDb(f, newAssignmentsByDate[f]))
    );

    const targetDate = targetRoutes[0]?.fecha || Object.keys(newAssignmentsByDate)[0] || '14-10-2026';
    const synced = syncHistoryAndSavedForDate(get(), targetDate, newAssignmentsByDate[targetDate] || []);

    const currentBaseline = get().savedRuteoBaseline || {};
    const updatedBaseline = { ...currentBaseline };
    if (!updatedBaseline[targetDate] || updatedBaseline[targetDate].length === 0) {
      updatedBaseline[targetDate] = JSON.parse(JSON.stringify(newAssignmentsByDate[targetDate] || []));
      persistSavedBaseline(updatedBaseline);
    }

    set({
      transmittedAssignments: newAssignmentsByDate,
      transformedRoutes: nextTransformed,
      savedRuteoBaseline: updatedBaseline,
      selectedDisponibilizarDate: targetDate,
      ...synced
    });

    toast.success(`Transmitido a Disponibilización: ${totalAdded} ruta(s) nueva(s), ${totalUpdated} actualizada(s). Guardado en servidor.`);
    return true;
  },

  // Inicializar y sincronizar asignaciones, ruteo overrides e histórico desde Supabase (Lectura pura sin escrituras automáticas)
  availableDbDates: [],

  initPlanningFromDb: async () => {
    try {
      const currentSync = get().cloudSyncStatus;
      if (currentSync === 'syncing') return;

      set({ cloudSyncStatus: 'syncing' });
      const dbState = await fetchPlanningStateFromDb();
      if (!dbState) {
        set({ cloudSyncStatus: 'offline' });
        return;
      }

      const { 
        assignmentsMap, 
        availableDateKeys,
        ruteoOverridesFromDb, 
        historyListFromDb, 
        changeHistoryListFromDb,
        transformedRoutesFromDb,
        transformedRoutesMeta 
      } = dbState;

      const currentState = get();

      // Transformed Routes (Ruteo / Asignación Diaria):
      let effectiveTransformed = currentState.transformedRoutes;
      if (transformedRoutesFromDb && Array.isArray(transformedRoutesFromDb) && transformedRoutesFromDb.length > 0) {
        effectiveTransformed = transformedRoutesFromDb.map(r => {
          const paradas = healParadasWithPreloaded(r.ruta, r.paradas, r.fecha);
          const distinctAmbientes = Array.from(new Set(paradas.map(p => p.ambiente))).sort();
          return {
            ...r,
            ambientes: distinctAmbientes.length > 0 ? distinctAmbientes : (r.ambientes || ['S']),
            paradas
          };
        });
        try {
          localStorage.setItem('keylogistics_transformed_routes_v2', JSON.stringify(effectiveTransformed));
        } catch (e) {}
      }

      set(state => {
        const mergedAssignments = {};
        // Normalizar todas las fechas existentes en el estado local
        Object.entries(state.transmittedAssignments || {}).forEach(([f, rows]) => {
          const cleanF = normalizeDate(f) || f;
          if (!cleanF || cleanF.startsWith('__') || cleanF === 'Sin Fecha') return;
          mergedAssignments[cleanF] = rows;
        });

        Object.entries(assignmentsMap).forEach(([fecha, dbRows]) => {
          const cleanFecha = normalizeDate(fecha) || fecha;
          if (!cleanFecha || cleanFecha.startsWith('__') || cleanFecha === 'Sin Fecha') return;
          const localRows = mergedAssignments[cleanFecha] || [];
          if (!localRows || localRows.length === 0) {
            mergedAssignments[cleanFecha] = dbRows;
          } else {
            // La BD es la autoridad central sincronizada entre todos los computadores
            // Preservar la lista de la BD directamente para reflejar inmediatamente asignaciones y desasignaciones
            const dbHasAssignments = dbRows.some(r => r.conductor_name || r.camion);
            
            if (dbHasAssignments) {
              mergedAssignments[cleanFecha] = [...dbRows];
            } else {
              // Si la BD para esta fecha aún no tiene asignaciones, pero el usuario local ya tiene asignaciones en curso
              const localHasAssignments = localRows.some(r => r.conductor_name || r.camion);
              if (localHasAssignments) {
                const localRowMap = new Map();
                localRows.forEach(lr => {
                  const k = `${lr.ruta || ''}:::${lr.id || ''}`;
                  localRowMap.set(k, lr);
                });
                mergedAssignments[cleanFecha] = dbRows.map(dbR => {
                  const k = `${dbR.ruta || ''}:::${dbR.id || ''}`;
                  const lr = localRowMap.get(k) || localRows.find(l => l.ruta && String(l.ruta).trim() === String(dbR.ruta).trim());
                  return lr ? { ...dbR, ...lr } : dbR;
                });
              } else {
                mergedAssignments[cleanFecha] = [...dbRows];
              }
            }

            // Preservar rutas aperturadas localmente si aún no existen en DB
            const dbRouteKeys = new Set(dbRows.map(dr => String(dr.ruta).trim()));
            localRows.forEach(lr => {
              if (lr.isAperturada && !dbRouteKeys.has(String(lr.ruta).trim())) {
                mergedAssignments[cleanFecha].push(lr);
              }
            });
          }
        });

        const mergedSaved = {};
        Object.entries(state.savedRuteoByDate || {}).forEach(([f, rows]) => {
          const cleanF = normalizeDate(f) || f;
          if (!cleanF || cleanF.startsWith('__') || cleanF === 'Sin Fecha') return;
          mergedSaved[cleanF] = rows;
        });
        Object.assign(mergedSaved, mergedAssignments);

        const mergedBaseline = {};
        Object.entries(state.savedRuteoBaseline || {}).forEach(([f, rows]) => {
          const cleanF = normalizeDate(f) || f;
          if (!cleanF || cleanF.startsWith('__') || cleanF === 'Sin Fecha') return;
          mergedBaseline[cleanF] = rows;
        });
        Object.assign(mergedBaseline, mergedAssignments);
        const mergedOverrides = ruteoOverridesFromDb 
          ? { ...state.ruteoOverrides, ...ruteoOverridesFromDb } 
          : state.ruteoOverrides;
        const mergedHistory = historyListFromDb && historyListFromDb.length > 0 
          ? historyListFromDb 
          : state.savedHistoryList;
        const mergedChangeHistory = changeHistoryListFromDb && Array.isArray(changeHistoryListFromDb) && changeHistoryListFromDb.length > 0
          ? changeHistoryListFromDb
          : state.changeHistoryList;

        try {
          localStorage.setItem('keylogistics_transmitted_assignments', JSON.stringify(mergedAssignments));
          localStorage.setItem('keylogistics_saved_ruteo', JSON.stringify(mergedSaved));
          localStorage.setItem('keylogistics_saved_baseline', JSON.stringify(mergedBaseline));
          if (ruteoOverridesFromDb) {
            localStorage.setItem('keylogistics_ruteo_overrides_v1', JSON.stringify(mergedOverrides));
          }
          if (historyListFromDb) {
            localStorage.setItem('keylogistics_saved_history_list', JSON.stringify(mergedHistory));
          }
          if (changeHistoryListFromDb) {
            localStorage.setItem('keylogistics_change_history', JSON.stringify(mergedChangeHistory));
          }
        } catch (e) {}

        const allDispDates = Object.keys(mergedAssignments || {});
        const mostRecentDispDate = getMostRecentDate(allDispDates, '28-10-2026');
        const mostRecentRuteoDate = getMostRecentDate(Object.keys(mergedSaved || {}), '28-10-2026');

        return {
          transformedRoutes: effectiveTransformed,
          isTransformed: effectiveTransformed && effectiveTransformed.length > 0,
          fileName: transformedRoutesMeta?.fileName || state.fileName,
          transmittedAssignments: mergedAssignments,
          savedRuteoByDate: mergedSaved,
          savedRuteoBaseline: mergedBaseline,
          ruteoOverrides: mergedOverrides,
          savedHistoryList: mergedHistory,
          changeHistoryList: mergedChangeHistory,
          selectedDisponibilizarDate: (state.selectedDisponibilizarDate && state.selectedDisponibilizarDate !== '14-10-2026' && mergedAssignments[state.selectedDisponibilizarDate])
            ? state.selectedDisponibilizarDate
            : mostRecentDispDate,
          selectedRuteoDate: (state.selectedRuteoDate && state.selectedRuteoDate !== '14-10-2026' && mergedSaved[state.selectedRuteoDate])
            ? state.selectedRuteoDate
            : mostRecentRuteoDate,
          availableDbDates: Array.from(new Set([...(availableDateKeys || []), ...allDispDates])),
          cloudSyncStatus: 'synced',
          lastCloudSync: new Date().toISOString()
        };
      });
    } catch (e) {
      console.warn('Error inicializando planning desde DB:', e);
      set({ cloudSyncStatus: 'offline' });
    }
  },

  // Carga bajo demanda de históricos para no sobrecargar el inicio de la app
  loadHistoricalSnapshots: async () => {
    try {
      const snapshots = await fetchHistoricalSnapshotsFromDb();
      if (snapshots && Array.isArray(snapshots) && snapshots.length > 0) {
        set({ savedHistoryList: snapshots });
        try {
          localStorage.setItem('keylogistics_saved_history_list', JSON.stringify(snapshots));
        } catch (e) {}
      }
    } catch (e) {
      console.warn('Error en loadHistoricalSnapshots:', e);
    }
  },

  // Carga bajo demanda de una fecha específica desde Supabase (para fechas más allá de las 12 iniciales)
  loadAssignmentDateFromDb: async (fechaDmy) => {
    const cleanFecha = normalizeDate(fechaDmy) || fechaDmy;
    if (!cleanFecha || cleanFecha.startsWith('__') || cleanFecha === 'Sin Fecha') return [];
    const parts = String(cleanFecha).split('-');
    const candidateKeys = Array.from(new Set([
      cleanFecha,
      cleanFecha.replace(/-/g, '/'),
      ...(parts.length === 3 && parts[2].length === 4 ? [`${parts[2]}-${parts[1]}-${parts[0]}`] : [])
    ]));
    try {
      const { data, error } = await withTimeout(
        supabase
          .from('planning_assignments')
          .select('fecha, assignments')
          .in('fecha', candidateKeys)
          .limit(1),
        20000
      );
      if (error) {
        console.warn(`Error cargando fecha ${cleanFecha} desde Supabase:`, error);
        return [];
      }
      const rawRows = data?.[0]?.assignments;
      if (!Array.isArray(rawRows) || rawRows.length === 0) return [];

      const healedRows = rawRows.map(r => ({
        ...r,
        fecha: cleanFecha,
        transportista: ensureRowTransportista(r),
        paradas: healParadasWithPreloaded(r.ruta, r.paradas, cleanFecha)
      }));

      set((state) => ({
        transmittedAssignments: {
          ...(state.transmittedAssignments || {}),
          [cleanFecha]: healedRows
        },
        savedRuteoByDate: {
          ...(state.savedRuteoByDate || {}),
          [cleanFecha]: healedRows
        }
      }));
      return healedRows;
    } catch (e) {
      console.warn(`Excepción cargando fecha ${cleanFecha} desde Supabase:`, e);
      return [];
    }
  },

  // Carga bajo demanda del historial de cambios (auditoría)
  loadChangeHistory: async () => {
    try {
      const changes = await fetchChangeHistoryFromDb();
      if (changes && Array.isArray(changes) && changes.length > 0) {
        set({ changeHistoryList: changes });
        try {
          localStorage.setItem('keylogistics_change_history', JSON.stringify(changes));
        } catch (e) {}
      }
    } catch (e) {
      console.warn('Error en loadChangeHistory:', e);
    }
  },

  // Sincronizar todos los datos locales con la nube Supabase bajo demanda
  syncAllToCloud: async () => {
    try {
      set({ cloudSyncStatus: 'syncing' });
      toast.loading('Sincronizando todas las asignaciones con la nube...', { id: 'cloud-sync-all' });
      const state = get();
      const promises = [];

      // 1. Subir transformedRoutes
      if (state.transformedRoutes && state.transformedRoutes.length > 0) {
        promises.push(persistTransformedRoutesToDb(state.transformedRoutes, {
          fileName: state.fileName || 'Planificación Diaria',
          date: state.transformedRoutes[0]?.fecha || ''
        }));
      }

      // 2. Subir asignaciones por cada fecha disponible
      let count = 0;
      if (state.transmittedAssignments && typeof state.transmittedAssignments === 'object') {
        Object.entries(state.transmittedAssignments).forEach(([fecha, rows]) => {
          if (fecha && !fecha.startsWith('__') && Array.isArray(rows) && rows.length > 0) {
            promises.push(persistAssignmentsToDb(fecha, rows, true));
            count++;
          }
        });
      }

      // 3. Subir overrides e histórico
      if (state.ruteoOverrides) {
        promises.push(persistRuteoOverridesToDb(state.ruteoOverrides));
      }
      if (state.savedHistoryList && state.savedHistoryList.length > 0) {
        promises.push(persistHistoryToDb(state.savedHistoryList));
      }
      if (state.changeHistoryList && state.changeHistoryList.length > 0) {
        promises.push(persistChangeHistoryToDb(state.changeHistoryList));
      }

      const results = await Promise.all(promises);
      const allSuccess = results.every(res => res !== false);

      if (allSuccess) {
        set({ cloudSyncStatus: 'synced', lastCloudSync: new Date().toISOString() });
        toast.success(`¡Sincronización completa! Se respaldaron ${count} fecha(s) en la nube para todos los computadores.`, { id: 'cloud-sync-all' });
        return true;
      } else {
        set({ cloudSyncStatus: 'error' });
        toast.warning('Se enviaron datos, pero el servidor Supabase tardó en responder. Verifica el estado en Supabase Dashboard.', { id: 'cloud-sync-all' });
        return false;
      }
    } catch (e) {
      console.error('Error sincronizando todo con la nube:', e);
      set({ cloudSyncStatus: 'offline' });
      toast.error('Error al sincronizar con la nube. Comprueba tu conexión o si Supabase está pausado.', { id: 'cloud-sync-all' });
      return false;
    }
  },

  // Exportar asignaciones en JSON para compartir directamente entre computadores
  exportPlanningStateJson: (targetDate = null) => {
    const state = get();
    const data = {
      version: CURRENT_STORAGE_VERSION,
      export_date: new Date().toISOString(),
      target_date: targetDate,
      transmittedAssignments: targetDate && state.transmittedAssignments?.[targetDate]
        ? { [targetDate]: state.transmittedAssignments[targetDate] }
        : state.transmittedAssignments,
      savedRuteoBaseline: targetDate && state.savedRuteoBaseline?.[targetDate]
        ? { [targetDate]: state.savedRuteoBaseline[targetDate] }
        : state.savedRuteoBaseline,
      savedRuteoByDate: targetDate && state.savedRuteoByDate?.[targetDate]
        ? { [targetDate]: state.savedRuteoByDate[targetDate] }
        : state.savedRuteoByDate,
      savedHistoryList: state.savedHistoryList,
      ruteoOverrides: state.ruteoOverrides,
      transformedRoutes: state.transformedRoutes
    };
    return JSON.stringify(data, null, 2);
  },

  // Importar asignaciones desde JSON generado en otro computador (o como respaldo ante caída del servidor)
  importPlanningStateFromJson: async (jsonString) => {
    try {
      if (!jsonString) return false;
      const data = typeof jsonString === 'string' ? JSON.parse(jsonString) : jsonString;

      const importedTransmitted = (data.transmittedAssignments && typeof data.transmittedAssignments === 'object')
        ? data.transmittedAssignments
        : (data.savedRuteoByDate && typeof data.savedRuteoByDate === 'object' ? data.savedRuteoByDate : null);

      if (!importedTransmitted || Object.keys(importedTransmitted).length === 0) {
        toast.error('El archivo JSON no contiene asignaciones válidas.');
        return false;
      }

      const currentState = get();
      const importDates = Object.keys(importedTransmitted);

      const mergedTransmitted = {
        ...(currentState.transmittedAssignments || {}),
        ...importedTransmitted
      };

      const fallbackBaseline = {};
      importDates.forEach(d => {
        if (!data.savedRuteoBaseline?.[d] && importedTransmitted[d]) {
          fallbackBaseline[d] = JSON.parse(JSON.stringify(importedTransmitted[d]));
        }
      });

      const mergedBaseline = {
        ...(currentState.savedRuteoBaseline || {}),
        ...fallbackBaseline,
        ...(data.savedRuteoBaseline || {})
      };
      const mergedSavedRuteo = {
        ...(currentState.savedRuteoByDate || {}),
        ...(data.savedRuteoByDate || {})
      };
      const mergedOverrides = {
        ...(currentState.ruteoOverrides || {}),
        ...(data.ruteoOverrides || {})
      };
      const mergedTransformed = Array.isArray(data.transformedRoutes) && data.transformedRoutes.length > 0
        ? data.transformedRoutes
        : currentState.transformedRoutes;

      // Sincronizar savedHistoryList y savedRuteoByDate para cada fecha importada
      // (Esto asegura que Ruteo, Envío de Rutas, Envío de Rutas Externos e Histórico de Disponibilización vean los datos al instante)
      let workingState = {
        ...currentState,
        transmittedAssignments: mergedTransmitted,
        savedRuteoBaseline: mergedBaseline,
        savedRuteoByDate: mergedSavedRuteo,
        ruteoOverrides: mergedOverrides
      };

      if (Array.isArray(data.savedHistoryList) && data.savedHistoryList.length > 0) {
        const existingByFecha = new Map((workingState.savedHistoryList || []).map(h => [h.fecha, h]));
        data.savedHistoryList.forEach(h => {
          if (h?.fecha && (!existingByFecha.has(h.fecha) || importDates.includes(h.fecha))) {
            existingByFecha.set(h.fecha, h);
          }
        });
        workingState.savedHistoryList = Array.from(existingByFecha.values());
      }

      let latestSynced = {
        savedRuteoByDate: mergedSavedRuteo,
        savedHistoryList: workingState.savedHistoryList || []
      };
      importDates.forEach(d => {
        const rowsForDate = mergedTransmitted[d] || [];
        if (rowsForDate.length > 0) {
          latestSynced = syncHistoryAndSavedForDate({ ...workingState, ...latestSynced }, d, rowsForDate);
        }
      });

      persistAssignments(mergedTransmitted);
      persistSavedBaseline(mergedBaseline);
      if (data.ruteoOverrides) {
        try { localStorage.setItem('keylogistics_ruteo_overrides_v1', JSON.stringify(mergedOverrides)); } catch (e) {}
      }

      const targetDate = (data.target_date && importedTransmitted[data.target_date])
        ? data.target_date
        : (importDates[0] || currentState.selectedDisponibilizarDate);

      set({
        transmittedAssignments: mergedTransmitted,
        savedRuteoBaseline: mergedBaseline,
        savedRuteoByDate: latestSynced.savedRuteoByDate,
        savedHistoryList: latestSynced.savedHistoryList,
        ruteoOverrides: mergedOverrides,
        transformedRoutes: mergedTransformed,
        selectedDisponibilizarDate: targetDate,
        selectedRuteoDate: targetDate
      });

      // Intentar subir a Supabase en segundo plano (sin bloquear si el servidor está caído)
      Promise.all([
        ...importDates.map(d => persistAssignmentsToDb(d, mergedTransmitted[d], true)),
        data.ruteoOverrides ? persistRuteoOverridesToDb(mergedOverrides) : Promise.resolve(true),
        latestSynced.savedHistoryList ? persistHistoryToDb(latestSynced.savedHistoryList) : Promise.resolve(true)
      ])
        .then(() => console.log('[Import] Asignaciones subidas a Supabase'))
        .catch(() => {});

      toast.success(`¡Respaldo JSON importado correctamente! Fecha(s): ${importDates.join(', ')}`);
      return { ok: true, targetDate, importDates };
    } catch (err) {
      console.error('Error importando JSON:', err);
      toast.error('Error al procesar el archivo JSON: ' + (err.message || 'Formato inválido'));
      return false;
    }
  },

  // Set selected date for Disponibilización
  setSelectedDisponibilizarDate: (date) => {
    set({ selectedDisponibilizarDate: date });
  },

  // Set selected date for Ruteo final view
  setSelectedRuteoDate: (date) => {
    set({ selectedRuteoDate: date });
  },

  // Update a single field in an assignment row (Sincroniza en tiempo real con Histórico, Ruteo y Supabase)
  updateAssignmentField: (fecha, rowId, field, value) => {
    set((state) => {
      const rows = state.transmittedAssignments[fecha] || [];
      const targetRow = rows.find(r => r.id === rowId);
      const targetRuta = targetRow?.ruta ? String(targetRow.ruta).trim() : null;

      // Mantener consistencia en todas las filas que compartan el mismo número de ruta
      const updatedRows = rows.map((r) => {
        if (r.id === rowId || (targetRuta && r.ruta && String(r.ruta).trim() === targetRuta)) {
          return { ...r, [field]: value };
        }
        return r;
      });
      const updatedMap = { ...state.transmittedAssignments, [fecha]: updatedRows };
      persistAssignments(updatedMap);
      persistAssignmentsToDb(fecha, updatedRows);
      const synced = syncHistoryAndSavedForDate(state, fecha, updatedRows);
      return { 
        transmittedAssignments: updatedMap,
        ...synced
      };
    });
  },

  // Batch update fields on multiple rows (Sincroniza en tiempo real con toda la ruta, Histórico, Ruteo y Supabase)
  batchUpdateRows: (fecha, rowIds, updates) => {
    set((state) => {
      const rows = state.transmittedAssignments[fecha] || [];
      const idSet = new Set(rowIds);

      // Identificar todos los números de ruta afectados para mantener coherencia en toda la ruta
      const affectedRutas = new Set();
      rows.forEach(r => {
        if (idSet.has(r.id) && r.ruta) affectedRutas.add(String(r.ruta).trim());
      });

      const updatedRows = rows.map((r) => {
        const matchesId = idSet.has(r.id);
        const matchesRuta = r.ruta && affectedRutas.has(String(r.ruta).trim());
        if (matchesId || matchesRuta) {
          return { ...r, ...updates };
        }
        return r;
      });

      const updatedMap = { ...state.transmittedAssignments, [fecha]: updatedRows };
      persistAssignments(updatedMap);
      persistAssignmentsToDb(fecha, updatedRows);
      const synced = syncHistoryAndSavedForDate(state, fecha, updatedRows);
      return { 
        transmittedAssignments: updatedMap,
        ...synced
      };
    });
  },

  // Assign staff with automatic RUT autocomplete
  assignStaffToRows: (fecha, rowIds, staffMember, targetRole = 'conductor') => {
    if (!staffMember) return;
    const updates = {};
    if (targetRole === 'conductor') {
      updates.conductor_name = staffMember.name;
      updates.conductor_rut = staffMember.rut || '';
    } else if (targetRole === 'auxiliar') {
      updates.aux1_name = staffMember.name;
      updates.aux1_rut = staffMember.rut || '';
    } else if (targetRole === 'auxiliar2') {
      updates.aux2_name = staffMember.name;
      updates.aux2_rut = staffMember.rut || '';
    }

    get().batchUpdateRows(fecha, rowIds, updates);
    toast.success(`Asignado ${staffMember.name} a ${rowIds.length} fila(s)`);
  },

  // Assign truck with automatic tipo_equipo autocomplete
  assignTruckToRows: (fecha, rowIds, truck) => {
    if (!truck) return;
    const truckIdentifier = truck.internal_number ? `${truck.internal_number} (${truck.plate})` : truck.plate;
    const updates = {
      camion: truckIdentifier,
      tipo_equipo: truck.type || 'Camión'
    };
    if (truck.empresa_externa) {
      updates.empresa_externa = truck.empresa_externa;
    }

    get().batchUpdateRows(fecha, rowIds, updates);
    toast.success(`Camión ${truckIdentifier} asignado a ${rowIds.length} fila(s)`);
  },

  // Assign semirremolque to Rampla column
  assignRamplaToRows: (fecha, rowIds, truck) => {
    if (!truck) return;
    const ramplaIdentifier = truck.internal_number || truck.plate;
    get().batchUpdateRows(fecha, rowIds, { rampla: ramplaIdentifier });
    toast.success(`Rampla ${ramplaIdentifier} asignada a ${rowIds.length} fila(s)`);
  },

  // Clear slot from selected rows
  clearSlotFromRows: (fecha, rowIds, slot) => {
    const updates = {};
    if (slot === 'conductor') {
      updates.conductor_name = '';
      updates.conductor_rut = '';
    } else if (slot === 'auxiliar') {
      updates.aux1_name = '';
      updates.aux1_rut = '';
    } else if (slot === 'auxiliar2') {
      updates.aux2_name = '';
      updates.aux2_rut = '';
    } else if (slot === 'camion') {
      updates.camion = '';
      updates.tipo_equipo = '';
    } else if (slot === 'rampla') {
      updates.rampla = '';
    } else if (slot === 'vuelta') {
      updates.n_vuelta = '';
    }

    get().batchUpdateRows(fecha, rowIds, updates);
    toast.success(`Asignación limpiada en ${rowIds.length} fila(s)`);
  },

  // ELIMINAR RUTAS EN DISPONIBILIZACIÓN
  deleteAssignmentRows: (fecha, rowIds) => {
    if (!rowIds || rowIds.length === 0) return false;
    const idSet = new Set(rowIds);
    const { transmittedAssignments } = get();
    const currentRows = transmittedAssignments[fecha] || [];
    const updatedRows = currentRows.filter(r => !idSet.has(r.id));
    const updatedMap = { ...transmittedAssignments, [fecha]: updatedRows };

    persistAssignments(updatedMap);
    const synced = syncHistoryAndSavedForDate(get(), fecha, updatedRows);

    // Sincronizar con Supabase DB
    persistAssignmentsToDb(fecha, updatedRows);

    set({
      transmittedAssignments: updatedMap,
      ...synced
    });

    toast.success(`${rowIds.length} ruta(s) eliminada(s) de Disponibilización`);
    return true;
  },

  // DESASIGNAR CONDUCTOR O AUXILIAR AUTOMÁTICAMENTE AL MARCAR "AUSENTE"
  unassignWorkerByAbsence: async (isoDate, staffObj) => {
    if (!isoDate || !staffObj) return false;
    return get().reconcileAbsentWorkersBatch([{ isoDate, staffObj }], false);
  },

  // RECONCILIACIÓN EN LOTE DE TRABAJADORES AUSENTES (LIMPIA DISPONIBILIZACIÓN, HISTÓRICO Y ESTATUS DIARIO)
  reconcileAbsentWorkersBatch: async (absentPairs = [], silentToast = true) => {
    if (!Array.isArray(absentPairs) || absentPairs.length === 0) return false;

    const cleanRut = (r) => String(r || '').replace(/[^0-9kK]/g, '').toUpperCase();
    const cleanName = (n) =>
      String(n || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();

    const { transmittedAssignments } = get();
    const allDateKeys = Object.keys(transmittedAssignments || {});
    if (allDateKeys.length === 0) return false;

    // Agrupar ausentes por clave de fecha en transmittedAssignments
    const byTargetKey = new Map();
    absentPairs.forEach(({ isoDate, staffObj }) => {
      if (!isoDate || !staffObj) return;
      const cleanIso = String(isoDate).slice(0, 10);
      const parts = cleanIso.split('-');
      const dmy = parts.length === 3 && parts[0].length === 4 ? `${parts[2]}-${parts[1]}-${parts[0]}` : cleanIso;
      const cleanFecha = normalizeDate(dmy) || dmy;
      const targetKey = allDateKeys.find((k) => normalizeDate(k) === cleanFecha || k === cleanFecha);
      if (!targetKey) return;

      const sRut = cleanRut(staffObj.rut);
      const sName = cleanName(staffObj.name);
      if (!sRut && !sName) return;

      if (!byTargetKey.has(targetKey)) byTargetKey.set(targetKey, []);
      byTargetKey.get(targetKey).push({ sRut, sName, displayName: staffObj.name });
    });

    if (byTargetKey.size === 0) return false;

    let anyModified = false;
    let updatedMap = { ...transmittedAssignments };
    let lastSynced = null;
    const touchedKeys = [];
    const freedNames = new Set();

    byTargetKey.forEach((absentList, targetKey) => {
      const currentRows = updatedMap[targetKey];
      if (!Array.isArray(currentRows) || currentRows.length === 0) return;

      let modifiedCount = 0;
      const updatedRows = currentRows.map((row) => {
        let changed = false;
        const next = { ...row };

        absentList.forEach(({ sRut, sName, displayName }) => {
          const isMatch = (rutVal, nameVal) => {
            const r = cleanRut(rutVal);
            const n = cleanName(nameVal);
            return Boolean((sRut && r && r === sRut) || (sName && n && n === sName));
          };

          if (isMatch(next.conductor_rut, next.conductor_name) || (!next.conductor_name && isMatch(next.conductor_rut, next.conductor))) {
            next.conductor_name = '';
            next.conductor_rut = '';
            next.conductor = '';
            next.conductor_id = null;
            changed = true;
            if (displayName) freedNames.add(displayName);
          }
          if (isMatch(next.aux1_rut, next.aux1_name)) {
            next.aux1_name = '';
            next.aux1_rut = '';
            next.aux1_id = null;
            changed = true;
            if (displayName) freedNames.add(displayName);
          }
          if (isMatch(next.aux2_rut, next.aux2_name)) {
            next.aux2_name = '';
            next.aux2_rut = '';
            next.aux2_id = null;
            changed = true;
            if (displayName) freedNames.add(displayName);
          }
          if (next.auxiliar && sName && cleanName(next.auxiliar).includes(sName)) {
            const remaining = [next.aux1_name, next.aux2_name].filter(Boolean).join(' / ');
            next.auxiliar = remaining;
            changed = true;
            if (displayName) freedNames.add(displayName);
          }
        });

        if (changed) modifiedCount += 1;
        return next;
      });

      if (modifiedCount > 0) {
        anyModified = true;
        updatedMap[targetKey] = updatedRows;
        touchedKeys.push({ targetKey, updatedRows });
      }
    });

    if (!anyModified) return false;

    persistAssignments(updatedMap);
    let currentState = get();
    touchedKeys.forEach(({ targetKey, updatedRows }) => {
      lastSynced = syncHistoryAndSavedForDate({ ...currentState, transmittedAssignments: updatedMap }, targetKey, updatedRows);
      currentState = { ...currentState, ...lastSynced };
    });

    set({
      transmittedAssignments: updatedMap,
      ...(lastSynced || {})
    });

    await Promise.all([
      ...touchedKeys.map(({ targetKey, updatedRows }) => persistAssignmentsToDb(targetKey, updatedRows, true)),
      lastSynced?.savedHistoryList ? persistHistoryToDb(lastSynced.savedHistoryList) : Promise.resolve(true)
    ]);

    if (!silentToast && freedNames.size > 0) {
      toast.info(`Se liberó la asignación de ${Array.from(freedNames).join(', ')} por estado Ausente (Disponibilización, Histórico y Estatus Diario).`);
    }
    return true;
  },

  // TRANSMITIR RUTAS ESPECIALES A DISPONIBILIZACIÓN
  transmitSpecialRoutes: async (fecha, specialRoutes) => {
    if (!specialRoutes || !Array.isArray(specialRoutes) || specialRoutes.length === 0) {
      toast.warning('No hay rutas especiales seleccionadas para transmitir.');
      return false;
    }

    set({ cloudSyncStatus: 'syncing' });

    try {
      const { transmittedAssignments, transformedRoutes } = get();
      const fallbackFecha = normalizeDate(fecha) || normalizeDate(new Date());
      const nextAssignments = { ...transmittedAssignments };

      // Agrupar rutas especiales por fecha efectiva (soporta archivos multi-fecha o mono-fecha)
      const routesByDate = new Map();
      specialRoutes.forEach((sr, idx) => {
        const effFecha = normalizeDate(sr.fecha || sr.Fecha) || fallbackFecha;
        if (!routesByDate.has(effFecha)) {
          routesByDate.set(effFecha, []);
        }
        routesByDate.get(effFecha).push({ ...sr, idx });
      });

      let totalAdded = 0;
      let totalUpdated = 0;
      let allCloudOk = true;
      let latestSynced = {};

      for (const [targetFecha, routesForDate] of routesByDate.entries()) {
        // Consultar el estado más reciente en Supabase para esa fecha y evitar sobrescribir cambios de otros computadores
        let cloudRows = null;
        try {
          const { data: remoteRow, error: remoteErr } = await withTimeout(
            supabase
              .from('planning_assignments')
              .select('assignments')
              .eq('fecha', targetFecha)
              .maybeSingle(),
            6000
          );
          if (!remoteErr && Array.isArray(remoteRow?.assignments)) {
            cloudRows = remoteRow.assignments;
          }
        } catch (e) {}

        const baseRows = Array.isArray(cloudRows)
          ? cloudRows
          : (Array.isArray(nextAssignments[targetFecha]) ? nextAssignments[targetFecha] : []);
        const currentRows = [...baseRows];

        routesForDate.forEach((sr) => {
          const rutaClean = String(sr.ruta).trim();
          const existingIdx = currentRows.findIndex(r => String(r.ruta).trim() === rutaClean);

          if (existingIdx >= 0) {
            // La ruta ya existía: consolidar paradas nuevas preservando tripulación y camión asignados
            const old = currentRows[existingIdx];
            const oldParadas = old.paradas || [];
            const existingDestinos = new Set(oldParadas.map(p => (p.destino || '').trim().toUpperCase()));

            // Agregar paradas nuevas que no estaban
            const newParadas = (sr.paradas || []).filter(p => !existingDestinos.has((p.destino || '').trim().toUpperCase()));
            const mergedParadas = [...oldParadas, ...newParadas];

            const distinctDestinos = new Set(mergedParadas.map(p => (p.destino || '').trim().toUpperCase()));
            const totalVolumen = mergedParadas.reduce((a, b) => a + (parseFloat(b.volumen) || 0), 0);
            const totalPeso = mergedParadas.reduce((a, b) => a + (parseFloat(b.peso) || 0), 0);
            const totalCajas = mergedParadas.reduce((a, b) => a + (parseInt(b.cantCJ, 10) || 0), 0);

            currentRows[existingIdx] = {
              ...old,
              locales: distinctDestinos.size || 1,
              m3: Number(totalVolumen.toFixed(4)),
              peso: Number(totalPeso.toFixed(2)),
              cantCJ: totalCajas,
              referencia: old.referencia ? `${old.referencia} | Especial` : 'Ruta Especial (Destinos Nuevos)',
              paradas: mergedParadas,
              isSpecialRoute: true
            };
            totalUpdated++;
          } else {
            // Nueva ruta especial: crear registro listo para asignar en Disponibilización
            const masterOp = findOperationForRoute(rutaClean);
            const resolvedTransp = ensureRowTransportista({
              ruta: rutaClean,
              transportista: sr.transportista,
              paradas: sr.paradas
            });
            const resolvedOp = getOperacionName(rutaClean, sr.nombreRuta, resolvedTransp);
            const resolvedDenom = masterOp?.denominacion || sr.nombreRuta || `Ruta ${rutaClean}`;
            const newAssignmentRow = {
              id: `disp-${targetFecha}-${rutaClean}-${Date.now()}-${sr.idx}-${Math.random().toString(36).substring(2, 6)}`,
              fecha: targetFecha,
              conductor_name: '',
              conductor_rut: '',
              aux1_name: '',
              aux1_rut: '',
              aux2_name: '',
              aux2_rut: '',
              camion: '',
              tipo_equipo: '',
              rampla: '',
              n_vuelta: '',
              tipo_servicio: 'Distribución',
              ruta: rutaClean,
              cliente: resolvedOp || sr.nombreRuta || `Ruta ${rutaClean}`,
              operacion: resolvedOp || sr.nombreRuta || `Ruta ${rutaClean}`,
              denominacion: resolvedDenom,
              transportista: resolvedTransp,
              codigo_transportista: resolvedTransp,
              referencia: 'Ruta Especial',
              locales: sr.recuentoDestino || (new Set((sr.paradas || []).map(p => p.destino)).size) || 1,
              m3: Number(parseFloat(sr.sumaVolumen || 0).toFixed(4)),
              peso: Number(parseFloat(sr.sumaPeso || 0).toFixed(2)),
              cantCJ: parseInt(sr.sumaCantCJ || 0, 10),
              isSpecialRoute: true,
              paradas: sr.paradas || []
            };
            currentRows.push(newAssignmentRow);
            totalAdded++;
          }
        });

        nextAssignments[targetFecha] = currentRows;
        latestSynced = syncHistoryAndSavedForDate({ ...get(), ...latestSynced }, targetFecha, currentRows);

        let dbOk = await persistAssignmentsToDb(targetFecha, currentRows, true);
        if (!dbOk) {
          await new Promise(resolve => setTimeout(resolve, 800));
          dbOk = await persistAssignmentsToDb(targetFecha, currentRows, false);
        }
        if (!dbOk) {
          allCloudOk = false;
        }
      }

      await persistAssignments(nextAssignments);
      if (latestSynced.savedHistoryList) {
        persistHistoryToDb(latestSynced.savedHistoryList);
      }

      // Sincronizar también con transformedRoutes (localStorage + Supabase __transformed_routes__) para que aparezcan en Asignación diaria y Ruteo en todos los computadores
      const nextTransformed = [...transformedRoutes];
      specialRoutes.forEach(sr => {
        const rutaClean = String(sr.ruta).trim();
        const masterOp = findOperationForRoute(rutaClean);
        const resolvedTransp = ensureRowTransportista({
          ruta: rutaClean,
          transportista: sr.transportista,
          paradas: sr.paradas
        });
        const resolvedOp = getOperacionName(rutaClean, sr.nombreRuta, resolvedTransp);
        const resolvedDenom = masterOp?.denominacion || sr.nombreRuta || `Ruta ${rutaClean}`;
        const ambientes = Array.from(new Set((sr.paradas || []).map(p => p.ambiente).filter(Boolean))).sort();
        const enrichedSr = {
          ...sr,
          ruta: rutaClean,
          fecha: normalizeDate(sr.fecha || sr.Fecha) || fallbackFecha,
          nombreRuta: resolvedDenom,
          denominacion: resolvedDenom,
          operacion: resolvedOp,
          cliente: resolvedOp,
          transportista: resolvedTransp,
          codigo_transportista: resolvedTransp,
          ambientes: ambientes.length > 0 ? ambientes : (sr.ambientes || ['S']),
          isStandard4Digit: /^[1-9]\d{3}$/.test(rutaClean),
          isSpecialRoute: true
        };

        const idx = nextTransformed.findIndex(r => String(r.ruta).trim() === rutaClean);
        if (idx >= 0) {
          const existing = nextTransformed[idx];
          const existingParadas = existing.paradas || [];
          const existingDestinos = new Set(existingParadas.map(p => String(p.destino || '').trim().toUpperCase()));
          const extraParadas = (enrichedSr.paradas || []).filter(p => !existingDestinos.has(String(p.destino || '').trim().toUpperCase()));
          const mergedParadas = [...existingParadas, ...extraParadas];
          const mergedAmbs = Array.from(new Set(mergedParadas.map(p => p.ambiente).filter(Boolean))).sort();
          nextTransformed[idx] = {
            ...existing,
            ...enrichedSr,
            paradas: mergedParadas,
            ambientes: mergedAmbs.length > 0 ? mergedAmbs : enrichedSr.ambientes,
            recuentoDestino: new Set(mergedParadas.map(p => p.destino).filter(Boolean)).size || enrichedSr.recuentoDestino,
            isSpecialRoute: true
          };
        } else {
          nextTransformed.push(enrichedSr);
        }
      });

      const primaryFecha = Array.from(routesByDate.keys())[0] || fallbackFecha;
      persistTransformedRoutes(nextTransformed, { fileName: get().fileName || 'Rutas Especiales', date: primaryFecha });
      const trDbOk = await persistTransformedRoutesToDb(nextTransformed, {
        fileName: get().fileName || 'Rutas Especiales',
        date: primaryFecha
      });
      if (!trDbOk) {
        allCloudOk = false;
      }

      set({
        transmittedAssignments: nextAssignments,
        transformedRoutes: nextTransformed,
        isTransformed: true,
        selectedDisponibilizarDate: primaryFecha,
        ...latestSynced,
        cloudSyncStatus: allCloudOk ? 'synced' : 'error',
        ...(allCloudOk ? { lastCloudSync: new Date().toISOString() } : {})
      });

      if (!allCloudOk) {
        toast.warning('Las rutas especiales se guardaron localmente, pero falló la sincronización con la nube para otros computadores. Intenta nuevamente.');
        return false;
      }

      toast.success(`${specialRoutes.length} ruta(s) especial(es) transmitida(s) a Disponibilización (${totalAdded} nuevas, ${totalUpdated} consolidadas)`);
      return true;
    } catch (err) {
      console.error('Error en transmitSpecialRoutes:', err);
      set({ cloudSyncStatus: 'error' });
      toast.error('Error al transmitir rutas especiales a la nube.');
      return false;
    }
  },

  // GUARDAR DISPONIBILIZACIÓN: Transmite devuelta al sub-menú "Ruteo" y a "Envío de rutas", actualiza baseline y guarda en histórico
  saveDisponibilizacion: async (fecha) => {
    const { transmittedAssignments, savedRuteoBaseline, ruteoOverrides } = get();
    const rows = transmittedAssignments[fecha] || [];

    if (rows.length === 0) {
      toast.warning(`No hay datos en la fecha ${fecha} para guardar.`);
      return false;
    }

    // Enriquecer cada fila con los metadatos de Ruteo (Turno, Hora Cita, Prioridad, Destino Prioritario)
    const dateOverrides = ruteoOverrides?.[fecha] || {};
    const enrichedRows = rows.map(r => {
      const vueltaKey = r.n_vuelta ? String(r.n_vuelta).trim() : '1';
      const hasAssignment = !!(r.camion && r.conductor_name);
      const tripKey = hasAssignment
        ? `${r.camion.trim()}:::${r.conductor_name.trim()}:::${vueltaKey}`
        : `single:::${r.ruta}:::${r.id}`;
      const ov = dateOverrides[tripKey] || {};
      return {
        ...r,
        turno: ov.turno !== undefined ? ov.turno : (r.turno || ''),
        hora_cita: ov.hora_cita !== undefined ? ov.hora_cita : (r.hora_cita || ''),
        prioridad: ov.prioridad !== undefined ? ov.prioridad : (r.prioridad || 'Normal'),
        destino_prioritario: ov.destino_prioritario !== undefined ? ov.destino_prioritario : (r.destino_prioritario || '')
      };
    });

    const synced = syncHistoryAndSavedForDate(get(), fecha, enrichedRows);
    const updatedBaseline = {
      ...(savedRuteoBaseline || {}),
      [fecha]: JSON.parse(JSON.stringify(enrichedRows))
    };
    persistSavedBaseline(updatedBaseline);

    const updatedAssignments = {
      ...(transmittedAssignments || {}),
      [fecha]: enrichedRows
    };
    persistAssignments(updatedAssignments);

    // Sincronizar inmediatamente con Supabase DB para todos los notebooks
    const dbOk = await persistAssignmentsToDb(fecha, enrichedRows);
    await persistRuteoOverridesToDb(ruteoOverrides);
    if (synced?.savedHistoryList) {
      await persistHistoryToDb(synced.savedHistoryList);
    }
    // Sincronizar automáticamente con Asistencia (Requisito 1: Marcar Trabajado si tiene Ruta asignada)
    syncDisponibilizacionToAttendance(fecha, enrichedRows);

    set({
      transmittedAssignments: updatedAssignments,
      ...synced,
      savedRuteoBaseline: updatedBaseline,
      selectedRuteoDate: fecha
    });

    const currentPending = get().pendingSyncDates || [];
    const nextPending = dbOk
      ? currentPending.filter(d => d !== fecha)
      : (currentPending.includes(fecha) ? currentPending : [...currentPending, fecha]);
    persistPendingSyncDates(nextPending);
    set({ pendingSyncDates: nextPending });

    if (dbOk) {
      toast.success(`¡Disponibilización del ${fecha} guardada y sincronizada en el servidor!`);
    } else {
      toast.warning(`Disponibilización guardada localmente. Sin conexión al servidor; se reintentará automáticamente o usa "Exportar" JSON.`);
    }
    return dbOk;
  },

  // Sincronizar manualmente la fecha activa con la nube
  syncActiveDateToCloud: async (fecha) => {
    const { transmittedAssignments, ruteoOverrides, savedHistoryList } = get();
    const rows = transmittedAssignments[fecha];
    if (!rows || rows.length === 0) {
      toast.warning(`No hay datos en la fecha ${fecha} para sincronizar.`);
      return false;
    }
    toast.loading(`Sincronizando ${fecha} con la nube...`, { id: 'cloud-sync' });
    const ok = await persistAssignmentsToDb(fecha, rows);
    if (ruteoOverrides) await persistRuteoOverridesToDb(ruteoOverrides);
    if (savedHistoryList) await persistHistoryToDb(savedHistoryList);
    const currentPending = get().pendingSyncDates || [];
    const nextPending = ok
      ? currentPending.filter(d => d !== fecha)
      : (currentPending.includes(fecha) ? currentPending : [...currentPending, fecha]);
    persistPendingSyncDates(nextPending);
    set({ pendingSyncDates: nextPending });
    if (ok) {
      toast.success(`¡Fecha ${fecha} sincronizada exitosamente con la nube! Tus colegas ya la ven reflejada.`, { id: 'cloud-sync' });
    } else {
      toast.error(`Error al sincronizar con la nube. Comprueba tu conexión a internet o intenta nuevamente.`, { id: 'cloud-sync' });
    }
    return ok;
  },

  // Reintento automático de fechas pendientes cuando vuelve la conexión al servidor
  retryPendingSync: async () => {
    const pending = get().pendingSyncDates || [];
    if (pending.length === 0) return true;
    const { transmittedAssignments, ruteoOverrides, savedHistoryList } = get();
    const stillPending = [];
    let syncedCount = 0;

    for (const fecha of pending) {
      const rows = transmittedAssignments?.[fecha];
      if (!rows || rows.length === 0) continue;
      const ok = await persistAssignmentsToDb(fecha, rows);
      if (ok) {
        syncedCount += 1;
      } else {
        stillPending.push(fecha);
      }
    }

    if (syncedCount > 0) {
      if (ruteoOverrides) await persistRuteoOverridesToDb(ruteoOverrides);
      if (savedHistoryList) await persistHistoryToDb(savedHistoryList);
      toast.success(`Conexión restablecida: ${syncedCount} fecha(s) pendiente(s) sincronizada(s) con el servidor.`);
    }
    persistPendingSyncDates(stillPending);
    set({ pendingSyncDates: stillPending });
    return stillPending.length === 0;
  },

  // REGISTRAR AUDITORÍA DE CAMBIOS (Requisito 2)
  recordChangeAudit: (entries) => {
    if (!entries || !Array.isArray(entries) || entries.length === 0) return;
    const current = get().changeHistoryList || [];
    const updated = [...entries, ...current];
    persistChangeHistory(updated);
    set({ changeHistoryList: updated });
    return true;
  },

  // Eliminar una fila individual del Histórico de cambios
  deleteChangeHistoryRow: (id) => {
    const current = get().changeHistoryList || [];
    const updated = current.filter(item => item.id !== id);
    persistChangeHistory(updated);
    set({ changeHistoryList: updated });
    toast.success('Registro de auditoría eliminado');
    return true;
  },

  // Eliminar lote de filas del Histórico de cambios
  deleteBatchChangeHistory: (ids) => {
    const idSet = new Set(ids);
    const current = get().changeHistoryList || [];
    const updated = current.filter(item => !idSet.has(item.id));
    persistChangeHistory(updated);
    set({ changeHistoryList: updated });
    toast.success(`${ids.length} registro(s) eliminado(s) del historial`);
    return true;
  },

  // Limpiar historial de cambios completo
  clearChangeHistory: () => {
    persistChangeHistory([]);
    set({ changeHistoryList: [] });
    toast.info('Histórico de cambios vaciado');
  },

  // ACTUALIZAR METADATOS DE RUTEO (Turno, Hora Cita, Prioridad, Destino Prioritario)
  updateRuteoTripField: (fecha, tripKey, field, value) => {
    set(state => {
      const dateOverrides = state.ruteoOverrides[fecha] || {};
      const tripData = dateOverrides[tripKey] || {};
      const updatedDateOverrides = {
        ...dateOverrides,
        [tripKey]: {
          ...tripData,
          [field]: value
        }
      };
      const nextOverrides = {
        ...state.ruteoOverrides,
        [fecha]: updatedDateOverrides
      };
      persistRuteoOverrides(nextOverrides);
      return { ruteoOverrides: nextOverrides };
    });
  },

  // ACTUALIZACIÓN MASIVA DE METADATOS DE RUTEO PARA FILAS SELECCIONADAS
  batchUpdateRuteoTripField: (fecha, tripKeys, updates) => {
    if (!tripKeys || tripKeys.length === 0) return;
    set(state => {
      const dateOverrides = { ...(state.ruteoOverrides[fecha] || {}) };
      tripKeys.forEach(tripKey => {
        dateOverrides[tripKey] = {
          ...(dateOverrides[tripKey] || {}),
          ...updates
        };
      });
      const nextOverrides = {
        ...state.ruteoOverrides,
        [fecha]: dateOverrides
      };
      persistRuteoOverrides(nextOverrides);
      return { ruteoOverrides: nextOverrides };
    });
  },

  // APERTURAR RUTA EN DISPONIBILIZACIÓN (Requisito 1)
  // Permite tomar paradas/filas completas de una ruta en Disponibilización y moverlas a una nueva ruta con numeración propia
  aperturarRutaEnDisponibilizacion: (fecha, sourceRowId, newRouteNumber, newRouteName, newTransportista, selectedParadaIds, selectedAmbientes = []) => {
    const { transmittedAssignments } = get();
    const cleanNewNumber = String(newRouteNumber || '').trim();
    if (!cleanNewNumber) {
      toast.error('Debes ingresar una numeración para la nueva ruta (Ej: 1611-B, 1700)');
      return false;
    }

    const currentRows = transmittedAssignments[fecha] || [];
    const sourceIndex = currentRows.findIndex(r => r.id === sourceRowId || String(r.ruta).trim() === String(sourceRowId).trim());
    if (sourceIndex < 0) {
      toast.error('No se encontró la ruta de origen en Disponibilización');
      return false;
    }

    const source = currentRows[sourceIndex];
    const sourceParadas = source.paradas || [];
    const idSet = new Set(selectedParadaIds.map(x => String(x)));

    const movedParadas = [];
    const remainingParadas = [];

    sourceParadas.forEach((p, idx) => {
      const matchId = String(p.id || `${source.ruta}-${idx}`);
      if (idSet.has(matchId)) {
        movedParadas.push(p);
      } else {
        remainingParadas.push(p);
      }
    });

    if (movedParadas.length === 0) {
      toast.error('Debes seleccionar al menos una parada para mover a la nueva ruta');
      return false;
    }

    // Actualizar ruta origen con métricas recalculadas
    const updatedSource = {
      ...source,
      paradas: remainingParadas,
      locales: new Set(remainingParadas.map(p => p.destino)).size,
      m3: Number(remainingParadas.reduce((a, b) => a + (parseFloat(b.volumen) || 0), 0).toFixed(4)),
      peso: Number(remainingParadas.reduce((a, b) => a + (parseFloat(b.peso) || 0), 0).toFixed(2)),
      cantCJ: Math.round(remainingParadas.reduce((a, b) => a + (parseFloat(b.cantCJ) || 0), 0)),
      isModified: true
    };

    // Crear nueva ruta aperturada con dotación y camión listos para asignar
    const newRow = {
      id: `disp-aperturada-${fecha}-${cleanNewNumber}-${Date.now()}`,
      fecha: fecha,
      conductor_name: '',
      conductor_rut: '',
      aux1_name: '',
      aux1_rut: '',
      aux2_name: '',
      aux2_rut: '',
      camion: '',
      tipo_equipo: '',
      rampla: '',
      n_vuelta: '',
      tipo_servicio: source.tipo_servicio || 'Distribución',
      ruta: cleanNewNumber,
      cliente: String(newRouteName || '').trim() || `${source.cliente} (Aperturada)`,
      transportista: String(newTransportista || '').trim() || source.transportista || 'T300',
      referencia: `Aperturada desde Ruta ${source.ruta}`,
      locales: new Set(movedParadas.map(p => p.destino)).size,
      m3: Number(movedParadas.reduce((a, b) => a + (parseFloat(b.volumen) || 0), 0).toFixed(4)),
      peso: Number(movedParadas.reduce((a, b) => a + (parseFloat(b.peso) || 0), 0).toFixed(2)),
      cantCJ: Math.round(movedParadas.reduce((a, b) => a + (parseFloat(b.cantCJ) || 0), 0)),
      paradas: movedParadas.map((p, pIdx) => ({
        ...p,
        id: `p-${cleanNewNumber}-${pIdx + 1}`,
        secuencia: p.secuencia || pIdx + 1
      })),
      isModified: true,
      isAperturada: true,
      parentRuta: source.ruta
    };

    const nextAssignments = { ...transmittedAssignments };
    const nextRows = [...currentRows];
    nextRows[sourceIndex] = updatedSource;
    nextRows.splice(sourceIndex + 1, 0, newRow);
    nextAssignments[fecha] = nextRows;

    persistAssignments(nextAssignments);
    persistAssignmentsToDb(fecha, nextRows);

    // Sincronizar en tiempo real con savedRuteo y savedHistory
    const synced = syncHistoryAndSavedForDate(get(), fecha, nextRows);

    set({
      transmittedAssignments: nextAssignments,
      ...synced
    });

    toast.success(`¡Ruta ${cleanNewNumber} aperturada con éxito en Disponibilización con ${movedParadas.length} parada(s)!`);
    return true;
  },

  // AGREGAR SERVICIOS EXTRAS (Requisito 5)
  // Permite agregar filas de servicios operativos adicionales (Retiro camión, Taller, Vulcanización, Traspasos, Apoyo Centro, etc.)
  // y transmitirlos a Histórico de Disponibilización con su fecha de registro.
  addExtraServices: (extraRows) => {
    if (!extraRows || !Array.isArray(extraRows) || extraRows.length === 0) {
      toast.warning('No hay servicios extras para guardar.');
      return false;
    }

    const { transmittedAssignments } = get();
    const nextAssignments = { ...transmittedAssignments };
    const affectedDates = new Set();

    extraRows.forEach((item, idx) => {
      const fecha = normalizeDate(item.fecha) || '14-10-2026';
      affectedDates.add(fecha);

      if (!nextAssignments[fecha]) {
        nextAssignments[fecha] = [];
      }

      const newId = `extra-${fecha}-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`;
      const extraAssignmentRow = {
        id: newId,
        fecha: fecha,
        conductor_name: item.conductor_name || '',
        conductor_rut: item.conductor_rut || '',
        aux1_name: item.aux1_name || '',
        aux1_rut: item.aux1_rut || '',
        aux2_name: item.aux2_name || '',
        aux2_rut: item.aux2_rut || '',
        camion: item.camion || '',
        tipo_equipo: item.tipo_equipo || 'Camión',
        rampla: item.rampla || '',
        n_vuelta: item.n_vuelta || '1',
        tipo_servicio: item.servicio || 'Servicio especial',
        ruta: item.ruta || (String(item.servicio || '').toUpperCase().startsWith('SPID') ? `SPID-${nextAssignments[fecha].length + 1}` : `EXT-${nextAssignments[fecha].length + 1}`),
        cliente: item.cliente || (String(item.servicio || '').toUpperCase().startsWith('SPID') ? 'SPID' : item.servicio || 'Servicio Extra'),
        operacion: item.operacion || (String(item.servicio || '').toUpperCase().startsWith('SPID') ? 'SPID' : item.servicio || 'Servicios Extras'),
        referencia: item.nota || 'Servicio Extra Operativo',
        locales: 1,
        m3: 0,
        peso: 0,
        cantCJ: 0,
        transportista: item.transportista || '',
        isExtraService: true,
        paradas: []
      };

      nextAssignments[fecha].push(extraAssignmentRow);
    });

    persistAssignments(nextAssignments);
    affectedDates.forEach(f => {
      persistAssignmentsToDb(f, nextAssignments[f]);
    });

    // Sincronizar cada fecha afectada con savedRuteo y savedHistory
    let currentStoreState = { ...get(), transmittedAssignments: nextAssignments };
    affectedDates.forEach(f => {
      const rowsForF = nextAssignments[f] || [];
      const synced = syncHistoryAndSavedForDate(currentStoreState, f, rowsForF);
      currentStoreState = { ...currentStoreState, ...synced };
    });

    set({
      transmittedAssignments: nextAssignments,
      savedRuteoByDate: currentStoreState.savedRuteoByDate,
      savedHistoryList: currentStoreState.savedHistoryList
    });

    toast.success(`¡${extraRows.length} servicio(s) extra(s) guardado(s) y transmitido(s) a Histórico de Disponibilización!`);
    return true;
  },

  // ==========================================
  // CONSULTA TEMPORAL DESDE GOOGLE DRIVE (En memoria sin ocupar Supabase)
  // ==========================================
  loadedDriveDates: {}, // { [fechaDmy]: { archivedAt, routesCount, changesCount, attendanceCount, hasEstatusDiario, estatusDiario, attendance } }

  injectDriveArchivedDayToMemory: (fechaDmy, dayData, archivedAt = null) => {
    if (!fechaDmy || !dayData) return false;
    const cleanFecha = normalizeDate(fechaDmy) || fechaDmy;
    const assignments = Array.isArray(dayData.assignments)
      ? dayData.assignments.map(r => ({
          ...r,
          fecha: cleanFecha,
          transportista: ensureRowTransportista(r),
          paradas: healParadasWithPreloaded(r.ruta, r.paradas, cleanFecha)
        }))
      : [];

    const ruteoOv = (dayData.ruteoOverrides && typeof dayData.ruteoOverrides === 'object')
      ? dayData.ruteoOverrides
      : {};

    const changeHist = Array.isArray(dayData.changeHistory)
      ? dayData.changeHistory
      : [];

    const savedHistEntry = dayData.savedHistoryEntry || (assignments.length > 0 ? {
      id: `drive-hist-${cleanFecha}`,
      fecha: cleanFecha,
      savedAt: archivedAt ? new Date(archivedAt).toLocaleString('es-CL') : 'Respaldo Google Drive',
      totalServicios: assignments.length,
      totalM3: assignments.reduce((acc, r) => acc + (parseFloat(r.m3) || 0), 0).toFixed(2),
      totalLocales: assignments.reduce((acc, r) => acc + (parseInt(r.locales, 10) || 0), 0),
      totalPeso: assignments.reduce((acc, r) => acc + (parseFloat(r.peso) || 0), 0).toFixed(2),
      totalCajas: assignments.reduce((acc, r) => acc + (parseInt(r.cantCJ, 10) || 0), 0),
      rows: assignments,
      isFromDrive: true
    } : null);

    set((state) => {
      const nextAssignments = {
        ...(state.transmittedAssignments || {}),
        ...(assignments.length > 0 ? { [cleanFecha]: assignments } : {})
      };

      const nextSavedRuteo = {
        ...(state.savedRuteoByDate || {}),
        ...(assignments.length > 0 ? { [cleanFecha]: assignments } : {})
      };

      const nextOverrides = {
        ...(state.ruteoOverrides || {}),
        ...(Object.keys(ruteoOv).length > 0 ? { [cleanFecha]: ruteoOv } : {})
      };

      let nextHistoryList = [...(state.savedHistoryList || [])];
      if (savedHistEntry) {
        nextHistoryList = [
          savedHistEntry,
          ...nextHistoryList.filter(h => normalizeDate(h.fecha) !== cleanFecha)
        ];
      }

      let nextChangeList = [...(state.changeHistoryList || [])];
      if (changeHist.length > 0) {
        const existingIds = new Set(nextChangeList.map(c => c.id));
        changeHist.forEach(ch => {
          if (!existingIds.has(ch.id)) {
            nextChangeList.push(ch);
          }
        });
      }

      return {
        transmittedAssignments: nextAssignments,
        savedRuteoByDate: nextSavedRuteo,
        ruteoOverrides: nextOverrides,
        savedHistoryList: nextHistoryList,
        changeHistoryList: nextChangeList,
        selectedDisponibilizarDate: cleanFecha,
        selectedRuteoDate: cleanFecha,
        loadedDriveDates: {
          ...(state.loadedDriveDates || {}),
          [cleanFecha]: {
            archivedAt: archivedAt || new Date().toISOString(),
            routesCount: assignments.length,
            changesCount: changeHist.length,
            attendanceCount: Array.isArray(dayData.attendance) ? dayData.attendance.length : 0,
            hasEstatusDiario: Boolean(dayData.estatusDiario?.processedData),
            estatusDiario: dayData.estatusDiario || null,
            attendance: Array.isArray(dayData.attendance) ? dayData.attendance : []
          }
        }
      };
    });

    return true;
  },

  removePurgedDatesFromLocalState: (purgedDatesArray) => {
    if (!Array.isArray(purgedDatesArray) || purgedDatesArray.length === 0) return;
    const purgedSet = new Set(purgedDatesArray.map(d => normalizeDate(d)));

    set((state) => {
      const nextAssignments = {};
      Object.entries(state.transmittedAssignments || {}).forEach(([k, v]) => {
        if (!purgedSet.has(normalizeDate(k))) nextAssignments[k] = v;
      });

      const nextSavedRuteo = {};
      Object.entries(state.savedRuteoByDate || {}).forEach(([k, v]) => {
        if (!purgedSet.has(normalizeDate(k))) nextSavedRuteo[k] = v;
      });

      const nextBaseline = {};
      Object.entries(state.savedRuteoBaseline || {}).forEach(([k, v]) => {
        if (!purgedSet.has(normalizeDate(k))) nextBaseline[k] = v;
      });

      const nextOverrides = {};
      Object.entries(state.ruteoOverrides || {}).forEach(([k, v]) => {
        if (!purgedSet.has(normalizeDate(k))) nextOverrides[k] = v;
      });

      const nextHistory = (state.savedHistoryList || []).filter(
        h => !purgedSet.has(normalizeDate(h?.fecha))
      );

      const nextChangeHistory = (state.changeHistoryList || []).filter(
        ch => !purgedSet.has(normalizeDate(ch?.fechaPlanificacion))
      );

      persistAssignments(nextAssignments);
      persistSavedRuteo(nextSavedRuteo);
      persistSavedBaseline(nextBaseline);
      try {
        localStorage.setItem('keylogistics_ruteo_overrides_v1', JSON.stringify(nextOverrides));
        localStorage.setItem('keylogistics_saved_history_list', JSON.stringify(nextHistory));
        localStorage.setItem('keylogistics_change_history', JSON.stringify(nextChangeHistory));
      } catch (e) {}

      const remainingDates = Object.keys(nextAssignments);
      const latestDate = getMostRecentDate(remainingDates, '28-10-2026');

      return {
        transmittedAssignments: nextAssignments,
        savedRuteoByDate: nextSavedRuteo,
        savedRuteoBaseline: nextBaseline,
        ruteoOverrides: nextOverrides,
        savedHistoryList: nextHistory,
        changeHistoryList: nextChangeHistory,
        selectedDisponibilizarDate: purgedSet.has(normalizeDate(state.selectedDisponibilizarDate))
          ? latestDate
          : state.selectedDisponibilizarDate,
        selectedRuteoDate: purgedSet.has(normalizeDate(state.selectedRuteoDate))
          ? latestDate
          : state.selectedRuteoDate
      };
    });
  }
}));

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    try {
      usePlanningStore.getState().retryPendingSync();
    } catch (e) {}
  });
}
