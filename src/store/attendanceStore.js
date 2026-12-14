import { create } from 'zustand';
import { supabase } from '../lib/supabase';
import { toast } from 'sonner';
import { usePlanningStore } from './planningStore';
import { useStaffStore } from './staffStore';

export const useAttendanceStore = create((set, get) => ({
  attendanceList: [],
  driveInjectedAttendance: [], // Registros cargados temporalmente desde Google Drive
  isLoading: false,

  fetchAttendanceByDateRange: async (startDate, endDate) => {
    set({ isLoading: true });
    try {
      // Helper para normalizar fecha YYYY-MM-DD y asegurar que el día no desborde el mes (ej: 2026-11-31 -> 2026-11-30)
      const sanitizeIsoDate = (dStr) => {
        if (!dStr || typeof dStr !== 'string') return dStr;
        const parts = dStr.split('-');
        if (parts.length === 3) {
          const y = Number(parts[0]);
          const m = Number(parts[1]);
          const d = Number(parts[2]);
          if (!isNaN(y) && !isNaN(m) && !isNaN(d) && m >= 1 && m <= 12) {
            const maxDays = new Date(y, m, 0).getDate();
            const safeD = Math.min(Math.max(1, d), maxDays);
            return `${parts[0]}-${String(m).padStart(2, '0')}-${String(safeD).padStart(2, '0')}`;
          }
        }
        return dStr;
      };

      const cleanStart = sanitizeIsoDate(startDate);
      const cleanEnd = sanitizeIsoDate(endDate);

      let allData = [];
      let from = 0;
      const limit = 1000;
      let hasMore = true;

      while (hasMore) {
        const { data, error } = await supabase
          .from('attendance')
          .select('*')
          .gte('date', cleanStart)
          .lte('date', cleanEnd)
          .order('id', { ascending: true })
          .range(from, from + limit - 1);

        if (error) throw error;
        
        if (data && data.length > 0) {
          allData = [...allData, ...data];
          from += limit;
          if (data.length < limit) {
            hasMore = false;
          }
        } else {
          hasMore = false;
        }
      }

      // Preservar registros inyectados desde Google Drive que pertenezcan a este rango y no estén aún en DB
      const injected = get().driveInjectedAttendance || [];
      const dbKeys = new Set(allData.map(r => `${r.staff_id}:::${r.date}`));
      injected.forEach(r => {
        if (r && r.staff_id && r.date && r.date >= cleanStart && r.date <= cleanEnd) {
          const k = `${r.staff_id}:::${r.date}`;
          if (!dbKeys.has(k)) {
            dbKeys.add(k);
            allData.push(r);
          }
        }
      });

      set({ attendanceList: allData });

      // Reconciliar en segundo plano cualquier trabajador ya marcado como "Ausente" que aún figure en ruta (Disponibilización + Histórico + Estatus Diario)
      const absentRows = allData.filter((r) => r.service_type === 'Ausente');
      if (absentRows.length > 0) {
        const staffList = useStaffStore.getState().staffList || [];
        const reconcile = usePlanningStore.getState().reconcileAbsentWorkersBatch;
        if (reconcile && staffList.length > 0) {
          const staffById = new Map(staffList.map((s) => [s.id, s]));
          const pairs = absentRows
            .map((r) => ({ isoDate: r.date, staffObj: staffById.get(r.staff_id) }))
            .filter((p) => p.staffObj);
          if (pairs.length > 0) {
            reconcile(pairs, true).catch(() => {});
          }
        }
      }

      return allData;
    } catch (err) {
      console.warn('[AttendanceStore] Error al cargar la asistencia en segundo plano:', err);
      return [];
    } finally {
      set({ isLoading: false });
    }
  },

  saveAttendanceBulk: async (attendanceRecords) => {
    set({ isLoading: true });
    try {
      const { error } = await supabase
        .from('attendance')
        .upsert(attendanceRecords, { onConflict: 'staff_id,date' });

      if (error) throw error;

      // Si algún trabajador quedó marcado como "Ausente", liberar su ruta asignada ese día y reflejar en Histórico y Estatus Diario
      const absentRecords = attendanceRecords.filter((r) => r.service_type === 'Ausente');
      if (absentRecords.length > 0) {
        const staffList = useStaffStore.getState().staffList || [];
        const reconcile = usePlanningStore.getState().reconcileAbsentWorkersBatch;
        if (reconcile) {
          const pairs = absentRecords
            .map((rec) => ({ isoDate: rec.date, staffObj: staffList.find((s) => s.id === rec.staff_id) }))
            .filter((p) => p.staffObj);
          if (pairs.length > 0) {
            await reconcile(pairs, false);
          }
        }
      }

      toast.success(`${attendanceRecords.length} registros guardados exitosamente`);
      return true;
    } catch (err) {
      console.error(err);
      toast.error('Error masivo: ' + (err.message || 'Desconocido'));
      return false;
    } finally {
      set({ isLoading: false });
    }
  },

  saveAttendanceRange: async (staffId, startDate, endDate, serviceType) => {
    set({ isLoading: true });
    try {
      const records = [];
      let currentStr = startDate;
      
      while (currentStr <= endDate) {
        const [y, m, d] = currentStr.split('-').map(Number);
        const loopDate = new Date(y, m - 1, d);

        // No contabilizar los días domingos (0 = Domingo en getDay())
        if (loopDate.getDay() !== 0) {
          records.push({
            staff_id: staffId,
            date: currentStr,
            service_type: serviceType
          });
        }
        
        // Avanzar 1 día de forma segura ignorando zonas horarias
        const nextDate = new Date(y, m - 1, d + 1);
        const ny = nextDate.getFullYear();
        const nm = String(nextDate.getMonth() + 1).padStart(2, '0');
        const nd = String(nextDate.getDate()).padStart(2, '0');
        currentStr = `${ny}-${nm}-${nd}`;
      }

      const { error } = await supabase
        .from('attendance')
        .upsert(records, { onConflict: 'staff_id,date' });

      if (error) throw error;

      if (serviceType === 'Ausente' && records.length > 0) {
        const staffList = useStaffStore.getState().staffList || [];
        const st = staffList.find((s) => s.id === staffId);
        const reconcile = usePlanningStore.getState().reconcileAbsentWorkersBatch;
        if (st && reconcile) {
          await reconcile(records.map((rec) => ({ isoDate: rec.date, staffObj: st })), false);
        }
      }

      toast.success(`Se asignó ${serviceType} desde ${startDate} hasta ${endDate}`);
      return true;
    } catch (err) {
      console.error(err);
      toast.error('Error de rango: ' + (err.message || 'Desconocido'));
      return false;
    } finally {
      set({ isLoading: false });
    }
  },

  injectDriveAttendanceToMemory: (driveRecords = []) => {
    if (!Array.isArray(driveRecords) || driveRecords.length === 0) return;
    set((state) => {
      const current = state.attendanceList || [];
      const currentInjected = state.driveInjectedAttendance || [];
      const keySet = new Set(current.map(r => `${r.staff_id}:::${r.date}`));
      const injectedKeySet = new Set(currentInjected.map(r => `${r.staff_id}:::${r.date}`));
      const merged = [...current];
      const mergedInjected = [...currentInjected];

      driveRecords.forEach(r => {
        if (r && r.staff_id && r.date) {
          const k = `${r.staff_id}:::${r.date}`;
          if (!keySet.has(k)) {
            keySet.add(k);
            merged.push(r);
          }
          if (!injectedKeySet.has(k)) {
            injectedKeySet.add(k);
            mergedInjected.push(r);
          }
        }
      });
      return {
        attendanceList: merged,
        driveInjectedAttendance: mergedInjected
      };
    });
  }
}));
