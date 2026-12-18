import { create } from 'zustand';
import { toast } from 'sonner';
import { supabase } from '../lib/supabase';
import {
  ROUTE_RANGES_STORAGE_KEY,
  setCustomRouteRanges,
  TRANSPORTISTA_MASTER_INFO
} from '../data/operacionesMaster';

const CONFIG_KEY = '__route_ranges_config__';

const loadLocalRules = () => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(ROUTE_RANGES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setCustomRouteRanges(parsed);
          return parsed;
        }
      }
    }
  } catch (e) {}
  return [];
};

const saveLocalRules = (rules) => {
  const safe = Array.isArray(rules) ? rules : [];
  setCustomRouteRanges(safe);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(ROUTE_RANGES_STORAGE_KEY, JSON.stringify(safe));
    }
  } catch (e) {}
};

const persistRulesToDb = async (rules) => {
  const { error } = await supabase
    .from('planning_assignments')
    .upsert(
      {
        fecha: CONFIG_KEY,
        assignments: rules,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'fecha' }
    );
  if (error) throw error;
};

export const useRouteRangesStore = create((set, get) => ({
  rules: loadLocalRules(),
  isLoading: false,
  isSaving: false,

  fetchRouteRanges: async () => {
    set({ isLoading: true });
    try {
      const { data, error } = await supabase
        .from('planning_assignments')
        .select('assignments')
        .eq('fecha', CONFIG_KEY)
        .maybeSingle();

      if (!error && data && Array.isArray(data.assignments)) {
        saveLocalRules(data.assignments);
        set({ rules: data.assignments });
      }
    } catch (err) {
      console.warn('[RouteRanges] Error cargando configuración desde Supabase:', err);
    } finally {
      set({ isLoading: false });
    }
  },

  addRouteRange: async (payload, username = 'Sistema') => {
    const desde = parseInt(payload.rutaDesde, 10);
    const hasta = parseInt(payload.rutaHasta, 10);
    if (isNaN(desde) || isNaN(hasta) || desde <= 0 || hasta < desde) {
      toast.error('El rango de rutas es inválido (Ruta Desde debe ser menor o igual a Ruta Hasta).');
      return false;
    }

    const transp = String(payload.transportista || '').trim().toUpperCase();
    if (!transp) {
      toast.error('Debe seleccionar un Transportista.');
      return false;
    }

    const transpInfo = TRANSPORTISTA_MASTER_INFO[transp];
    const operacion = String(payload.operacion || transpInfo?.operacion || '').trim();
    if (!operacion) {
      toast.error('Debe indicar la Operación / Cliente.');
      return false;
    }

    const now = new Date().toISOString();
    const newRule = {
      id: `range-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      rutaDesde: desde,
      rutaHasta: hasta,
      transportista: transp,
      operacion,
      nombreDisponibilizacion: String(payload.nombreDisponibilizacion || '').trim(),
      denominacionPrefix: String(payload.denominacionPrefix || '').trim(),
      activo: payload.activo !== false,
      createdAt: now,
      updatedAt: now,
      updatedBy: username
    };

    const nextRules = [newRule, ...get().rules];
    saveLocalRules(nextRules);
    set({ rules: nextRules, isSaving: true });

    try {
      await persistRulesToDb(nextRules);
      toast.success(`Rango ${desde}–${hasta} guardado y sincronizado en la nube.`);
      return true;
    } catch (err) {
      console.error('[RouteRanges] Error guardando en Supabase:', err);
      toast.warning('Guardado localmente, pero falló la sincronización con la nube.');
      return true;
    } finally {
      set({ isSaving: false });
    }
  },

  updateRouteRange: async (id, payload, username = 'Sistema') => {
    const desde = parseInt(payload.rutaDesde, 10);
    const hasta = parseInt(payload.rutaHasta, 10);
    if (isNaN(desde) || isNaN(hasta) || desde <= 0 || hasta < desde) {
      toast.error('El rango de rutas es inválido (Ruta Desde debe ser menor o igual a Ruta Hasta).');
      return false;
    }

    const transp = String(payload.transportista || '').trim().toUpperCase();
    const transpInfo = TRANSPORTISTA_MASTER_INFO[transp];
    const operacion = String(payload.operacion || transpInfo?.operacion || '').trim();
    if (!transp || !operacion) {
      toast.error('Transportista y Operación son obligatorios.');
      return false;
    }

    const nextRules = get().rules.map((r) =>
      r.id === id
        ? {
            ...r,
            rutaDesde: desde,
            rutaHasta: hasta,
            transportista: transp,
            operacion,
            nombreDisponibilizacion: String(payload.nombreDisponibilizacion || '').trim(),
            denominacionPrefix: String(payload.denominacionPrefix || '').trim(),
            activo: payload.activo !== false,
            updatedAt: new Date().toISOString(),
            updatedBy: username
          }
        : r
    );

    saveLocalRules(nextRules);
    set({ rules: nextRules, isSaving: true });

    try {
      await persistRulesToDb(nextRules);
      toast.success(`Rango ${desde}–${hasta} actualizado.`);
      return true;
    } catch (err) {
      console.error('[RouteRanges] Error actualizando en Supabase:', err);
      toast.warning('Actualizado localmente, pero falló la sincronización con la nube.');
      return true;
    } finally {
      set({ isSaving: false });
    }
  },

  toggleRouteRangeActive: async (id, username = 'Sistema') => {
    const nextRules = get().rules.map((r) =>
      r.id === id
        ? { ...r, activo: r.activo === false, updatedAt: new Date().toISOString(), updatedBy: username }
        : r
    );
    saveLocalRules(nextRules);
    set({ rules: nextRules, isSaving: true });
    try {
      await persistRulesToDb(nextRules);
    } catch (err) {
      console.error('[RouteRanges] Error cambiando estado en Supabase:', err);
      toast.warning('Estado actualizado localmente, error de conexión con la nube.');
    } finally {
      set({ isSaving: false });
    }
  },

  deleteRouteRange: async (id) => {
    const nextRules = get().rules.filter((r) => r.id !== id);
    saveLocalRules(nextRules);
    set({ rules: nextRules, isSaving: true });
    try {
      await persistRulesToDb(nextRules);
      toast.success('Rango eliminado.');
    } catch (err) {
      console.error('[RouteRanges] Error eliminando en Supabase:', err);
      toast.warning('Eliminado localmente, pero falló la sincronización con la nube.');
    } finally {
      set({ isSaving: false });
    }
  }
}));
