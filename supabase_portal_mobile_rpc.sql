-- Función RPC opcional para optimizar al máximo el Portal Mobile (/mis-rutas).
-- Filtra en Supabase por conductor/auxiliar y devuelve solo los campos necesarios
-- (sin rampla, cantCJ, peso, transportista ni paradas), reduciendo el tráfico de red.
-- Si aún no se ejecuta en Supabase, el portal mobile usa automáticamente el fallback acotado al periodo.

CREATE OR REPLACE FUNCTION public.get_worker_routes_period(
  p_worker_name TEXT,
  p_dates TEXT[]
)
RETURNS TABLE (
  fecha TEXT,
  conductor TEXT,
  auxiliar TEXT,
  camion TEXT,
  tipo_equipo TEXT,
  n_vuelta TEXT,
  ruta TEXT,
  cliente TEXT,
  operacion TEXT,
  locales INTEGER,
  m3 NUMERIC,
  referencia TEXT
)
LANGUAGE sql
STABLE
AS $$
  WITH target AS (
    SELECT lower(regexp_replace(trim(coalesce(p_worker_name, '')), '\s+', ' ', 'g')) AS norm_name
  )
  SELECT
    pa.fecha,
    COALESCE(NULLIF(r->>'conductor_name', ''), r->>'conductor') AS conductor,
    COALESCE(
      NULLIF(concat_ws(' / ', NULLIF(r->>'aux1_name', ''), NULLIF(r->>'aux2_name', '')), ''),
      r->>'auxiliar'
    ) AS auxiliar,
    r->>'camion' AS camion,
    r->>'tipo_equipo' AS tipo_equipo,
    r->>'n_vuelta' AS n_vuelta,
    r->>'ruta' AS ruta,
    r->>'cliente' AS cliente,
    r->>'operacion' AS operacion,
    COALESCE(NULLIF(r->>'locales', '')::INTEGER, jsonb_array_length(COALESCE(r->'paradas', '[]'::jsonb)), 0) AS locales,
    COALESCE(NULLIF(r->>'m3', '')::NUMERIC, 0) AS m3,
    COALESCE(
      NULLIF(r->>'ruteo_destino_prioritario', ''),
      NULLIF(r->>'referencia', ''),
      NULLIF(r->>'destino_prioritario', ''),
      ''
    ) AS referencia
  FROM public.planning_assignments pa
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(pa.assignments) = 'array' THEN pa.assignments ELSE '[]'::jsonb END
  ) AS r
  CROSS JOIN target t
  WHERE pa.fecha = ANY(p_dates)
    AND (
      lower(regexp_replace(trim(coalesce(r->>'conductor_name', r->>'conductor', '')), '\s+', ' ', 'g')) = t.norm_name
      OR lower(regexp_replace(trim(coalesce(r->>'aux1_name', '')), '\s+', ' ', 'g')) = t.norm_name
      OR lower(regexp_replace(trim(coalesce(r->>'aux2_name', '')), '\s+', ' ', 'g')) = t.norm_name
      OR lower(regexp_replace(trim(coalesce(r->>'auxiliar', '')), '\s+', ' ', 'g')) = t.norm_name
    );
$$;
