import React, { useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { usePlanningStore } from '../store/planningStore';

/**
 * Botón reutilizable para importar el archivo JSON de respaldo exportado desde Disponibilización.
 * Permite cargar los datos localmente en Ruteo, Envío de Rutas, Envío de Rutas Externos e Histórico de Disponibilización
 * incluso si el servidor (Supabase) no está disponible.
 */
export default function ImportJsonBackupButton({ onImported, className = '' }) {
  const importPlanningStateFromJson = usePlanningStore((s) => s.importPlanningStateFromJson);
  const fileInputRef = useRef(null);
  const [isImporting, setIsImporting] = useState(false);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const content = event.target?.result;
        if (typeof content === 'string') {
          const result = await importPlanningStateFromJson(content);
          if (result && result.ok && typeof onImported === 'function') {
            onImported(result);
          }
        }
      } catch (err) {
        console.error('Error leyendo archivo JSON:', err);
        toast.error('Error leyendo archivo JSON.');
      } finally {
        setIsImporting(false);
        e.target.value = '';
      }
    };
    reader.onerror = () => {
      setIsImporting(false);
      toast.error('No se pudo leer el archivo seleccionado.');
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileChange}
        className="hidden"
      />
      <button
        type="button"
        disabled={isImporting}
        onClick={() => fileInputRef.current?.click()}
        title="Importar respaldo JSON exportado desde Disponibilización (funciona aunque el servidor falle)"
        className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50/80 hover:bg-indigo-100 text-indigo-700 text-xs font-bold shadow-2xs transition-all cursor-pointer disabled:opacity-50 ${className}`}
      >
        <UploadCloud size={15} className="text-indigo-600 shrink-0" />
        <span>{isImporting ? 'Importando...' : 'Importar JSON'}</span>
      </button>
    </>
  );
}
