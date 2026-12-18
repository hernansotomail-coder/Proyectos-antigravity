import React, { useState, useEffect, useMemo } from 'react';
import {
  Wrench, Plus, Edit3, Trash2, Check, X, Search, RefreshCw,
  AlertTriangle, ShieldCheck, ArrowRight, Info, Power
} from 'lucide-react';
import { useRouteRangesStore } from '../store/routeRangesStore';
import { useAuthStore, canUserEditMenu } from '../store/authStore';
import { TRANSPORTISTA_MASTER_INFO, ALL_OPERACIONES } from '../data/operacionesMaster';
import { Button } from './ui/Button';

const SYSTEM_FIXED_RANGES = [
  { rango: '4840 – 4845', transportista: 'T306', operacion: 'Oxxo', disponibilizacion: 'Oxxo hielo', nota: 'Rango base Oxxo hielo' },
  { rango: '3800 – 3870', transportista: 'Según parada', operacion: 'Grupo copec', disponibilizacion: 'Grupo copec', nota: '1ra vuelta Grupo Copec' },
  { rango: '8200 – 8210', transportista: 'Según parada', operacion: 'Grupo copec', disponibilizacion: 'Grupo copec', nota: '2da vuelta Grupo Copec' },
  { rango: '2901 – 2930', transportista: 'T300-T302', operacion: 'REDESPACHO', disponibilizacion: 'REDESPACHO', nota: 'Redespacho Copec-AA' },
  { rango: '3901 – 3910', transportista: 'T411', operacion: 'Pedidos Ya', disponibilizacion: 'Pedidos Ya', nota: 'Pedidos Ya' },
  { rango: '1500 – 1549', transportista: 'T400', operacion: 'El Golfo', disponibilizacion: 'El Golfo', nota: 'Rutas Congelados' },
  { rango: '8360, 1962', transportista: 'T503', operacion: 'Centralizado', disponibilizacion: 'Centralizado', nota: 'Aramark rutas fijas' }
];

const EMPTY_FORM = {
  rutaDesde: '',
  rutaHasta: '',
  transportista: 'T306',
  operacion: 'Oxxo',
  nombreDisponibilizacion: '',
  denominacionPrefix: '',
  activo: true
};

export default function MantenedorRutas() {
  const { user } = useAuthStore();
  const canEdit = canUserEditMenu(user, 'route-maintainer');
  const {
    rules,
    isLoading,
    isSaving,
    fetchRouteRanges,
    addRouteRange,
    updateRouteRange,
    deleteRouteRange,
    toggleRouteRangeActive
  } = useRouteRangesStore();

  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [showSystemRanges, setShowSystemRanges] = useState(true);

  useEffect(() => {
    fetchRouteRanges();
  }, [fetchRouteRanges]);

  const transportistasList = useMemo(() => {
    return Object.values(TRANSPORTISTA_MASTER_INFO).sort((a, b) =>
      String(a.codigo).localeCompare(String(b.codigo))
    );
  }, []);

  const handleTransportistaChange = (code) => {
    const info = TRANSPORTISTA_MASTER_INFO[code];
    setForm((prev) => ({
      ...prev,
      transportista: code,
      operacion: info?.operacion || prev.operacion
    }));
  };

  const overlapWarning = useMemo(() => {
    const desde = parseInt(form.rutaDesde, 10);
    const hasta = parseInt(form.rutaHasta, 10);
    if (isNaN(desde) || isNaN(hasta) || hasta < desde) return null;
    const hit = rules.find((r) => {
      if (r.id === editingId || r.activo === false) return false;
      return desde <= r.rutaHasta && hasta >= r.rutaDesde;
    });
    return hit ? `Se superpone con la regla existente ${hit.rutaDesde}–${hit.rutaHasta} (${hit.transportista} / ${hit.operacion}).` : null;
  }, [form.rutaDesde, form.rutaHasta, rules, editingId]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const username = user?.username || 'Usuario';
    const ok = editingId
      ? await updateRouteRange(editingId, form, username)
      : await addRouteRange(form, username);

    if (ok) {
      setForm(EMPTY_FORM);
      setEditingId(null);
    }
  };

  const handleStartEdit = (rule) => {
    setEditingId(rule.id);
    setForm({
      rutaDesde: String(rule.rutaDesde),
      rutaHasta: String(rule.rutaHasta),
      transportista: rule.transportista || 'T306',
      operacion: rule.operacion || '',
      nombreDisponibilizacion: rule.nombreDisponibilizacion || '',
      denominacionPrefix: rule.denominacionPrefix || '',
      activo: rule.activo !== false
    });
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const filteredRules = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) =>
      String(r.rutaDesde).includes(q) ||
      String(r.rutaHasta).includes(q) ||
      String(r.transportista || '').toLowerCase().includes(q) ||
      String(r.operacion || '').toLowerCase().includes(q) ||
      String(r.nombreDisponibilizacion || '').toLowerCase().includes(q)
    );
  }, [rules, searchTerm]);

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex items-start gap-3.5">
          <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl border border-blue-100 shrink-0">
            <Wrench className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-900 tracking-tight">Mantenedor de rutas</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Asigna rangos de rutas a transportistas y operaciones existentes. Los cambios se sincronizan automáticamente en la nube para Ruteo, Briefing y Disponibilización.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => fetchRouteRanges()}
          disabled={isLoading}
          className="inline-flex items-center gap-2 text-xs font-bold shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Sincronizar
        </Button>
      </div>

      {/* Formulario de creación / edición */}
      {canEdit && (
        <form
          onSubmit={handleSubmit}
          className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide flex items-center gap-2">
              {editingId ? <Edit3 className="w-4 h-4 text-amber-600" /> : <Plus className="w-4 h-4 text-blue-600" />}
              {editingId ? 'Editar rango de rutas' : 'Nuevo rango de rutas'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={handleCancelEdit}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" /> Cancelar edición
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                Ruta Desde *
              </label>
              <input
                type="number"
                min="1"
                required
                value={form.rutaDesde}
                onChange={(e) => setForm((p) => ({ ...p, rutaDesde: e.target.value }))}
                placeholder="Ej: 4846"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                Ruta Hasta *
              </label>
              <input
                type="number"
                min="1"
                required
                value={form.rutaHasta}
                onChange={(e) => setForm((p) => ({ ...p, rutaHasta: e.target.value }))}
                placeholder="Ej: 4850"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                Transportista *
              </label>
              <select
                value={form.transportista}
                onChange={(e) => handleTransportistaChange(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-semibold bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              >
                {transportistasList.map((t) => (
                  <option key={t.codigo} value={t.codigo}>
                    {t.codigo} — {t.clienteCorto} ({t.bodega})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                Operación (Ruteo / Briefing) *
              </label>
              <select
                value={form.operacion}
                onChange={(e) => setForm((p) => ({ ...p, operacion: e.target.value }))}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-semibold bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              >
                {ALL_OPERACIONES.map((op) => (
                  <option key={op} value={op}>{op}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                Nombre en Disponibilización
              </label>
              <input
                type="text"
                value={form.nombreDisponibilizacion}
                onChange={(e) => setForm((p) => ({ ...p, nombreDisponibilizacion: e.target.value }))}
                placeholder="Opcional (ej: Oxxo hielo)"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              />
            </div>
          </div>

          {overlapWarning && (
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>{overlapWarning}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.activo}
                onChange={(e) => setForm((p) => ({ ...p, activo: e.target.checked }))}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Regla activa inmediatamente
            </label>

            <div className="flex items-center gap-2">
              {editingId && (
                <Button type="button" variant="outline" onClick={handleCancelEdit} className="text-xs">
                  Cancelar
                </Button>
              )}
              <Button type="submit" disabled={isSaving} className="inline-flex items-center gap-1.5 text-xs font-bold">
                <Check className="w-4 h-4" />
                {editingId ? 'Guardar cambios' : 'Agregar rango'}
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* Tabla de rangos personalizados */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide">
              Rangos configurados ({filteredRules.length})
            </h2>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar ruta, Txxx, operación..."
              className="w-full pl-9 pr-3 py-1.5 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black text-slate-500 uppercase tracking-wider">
                <th className="px-4 py-3">Rango de Rutas</th>
                <th className="px-4 py-3">Transportista</th>
                <th className="px-4 py-3">Operación (Ruteo / Briefing)</th>
                <th className="px-4 py-3">Nombre en Disponibilización</th>
                <th className="px-4 py-3 text-center">Estado</th>
                <th className="px-4 py-3">Última modificación</th>
                {canEdit && <th className="px-4 py-3 text-right">Acciones</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredRules.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 7 : 6} className="px-4 py-10 text-center text-slate-400">
                    No hay rangos personalizados registrados todavía. Usa el formulario superior para agregar uno.
                  </td>
                </tr>
              ) : (
                filteredRules.map((rule) => {
                  const isActive = rule.activo !== false;
                  const dispLabel = rule.nombreDisponibilizacion || rule.operacion;
                  return (
                    <tr key={rule.id} className={`hover:bg-slate-50/80 transition-colors ${!isActive ? 'opacity-60' : ''}`}>
                      <td className="px-4 py-3 font-black text-slate-900 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 bg-slate-100 px-2.5 py-1 rounded-lg border border-slate-200">
                          {rule.rutaDesde}
                          <ArrowRight className="w-3 h-3 text-slate-400" />
                          {rule.rutaHasta}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md">
                          {rule.transportista}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-800">{rule.operacion}</td>
                      <td className="px-4 py-3">
                        <span className={`font-semibold ${rule.nombreDisponibilizacion ? 'text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md' : 'text-slate-500'}`}>
                          {dispLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                          {isActive ? 'Activa' : 'Inactiva'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-500 text-[11px]">
                        {rule.updatedBy || 'Sistema'}
                        {rule.updatedAt ? ` · ${new Date(rule.updatedAt).toLocaleDateString('es-CL')}` : ''}
                      </td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            onClick={() => toggleRouteRangeActive(rule.id, user?.username || 'Usuario')}
                            className={`p-1.5 rounded-lg transition-colors ${isActive ? 'text-emerald-600 hover:bg-emerald-50' : 'text-slate-400 hover:bg-slate-100'}`}
                            title={isActive ? 'Desactivar regla' : 'Activar regla'}
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(rule)}
                            className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                            title="Editar rango"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteRouteRange(rule.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title="Eliminar rango"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Referencia de rangos base del sistema */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSystemRanges((v) => !v)}
          className="w-full p-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-slate-500" />
            <span className="text-xs font-black text-slate-700 uppercase tracking-wide">
              Rangos predefinidos del sistema ({SYSTEM_FIXED_RANGES.length})
            </span>
          </div>
          <span className="text-xs font-semibold text-blue-600">
            {showSystemRanges ? 'Ocultar' : 'Mostrar'}
          </span>
        </button>

        {showSystemRanges && (
          <div className="border-t border-slate-100 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase">
                  <th className="px-4 py-2.5">Rango</th>
                  <th className="px-4 py-2.5">Transportista</th>
                  <th className="px-4 py-2.5">Operación (Ruteo / Briefing)</th>
                  <th className="px-4 py-2.5">Disponibilización</th>
                  <th className="px-4 py-2.5">Descripción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {SYSTEM_FIXED_RANGES.map((item) => (
                  <tr key={item.rango} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2 font-bold text-slate-800">{item.rango}</td>
                    <td className="px-4 py-2 font-semibold text-slate-600">{item.transportista}</td>
                    <td className="px-4 py-2 font-semibold text-slate-700">{item.operacion}</td>
                    <td className="px-4 py-2 font-semibold text-emerald-700">{item.disponibilizacion}</td>
                    <td className="px-4 py-2 text-slate-500">{item.nota}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
