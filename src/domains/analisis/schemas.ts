import { z } from "zod";
import {
  isoDate,
  localeInput,
  nonEmptyString,
} from "../../shared/validation/common.js";

export const rankingProductSchema = z.enum([
  "plazosFijos",
  "prestamosPersonales",
  "prestamosHipotecarios",
  "prestamosPrendarios",
  "tarjetas",
]);

export const rankingModeSchema = z.enum(["entidad", "oferta"]);
export const rankingOrderSchema = z.enum(["asc", "desc"]);
export const rankingDenominationSchema = z.enum([
  "pesos",
  "uva",
  "dolares",
  "euros",
  "todas",
]);

const daysBetweenDates = (desde: string, hasta: string): number => {
  const start = Date.parse(`${desde}T00:00:00Z`);
  const end = Date.parse(`${hasta}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
};

const rankingTermDays = z.number().int().safe().min(0).max(36_500);

export const rankingInputSchema = z
  .object({
    producto: rankingProductSchema.describe(
      "Producto comparable de Transparencia a rankear (plazosFijos, prestamosPersonales, prestamosHipotecarios, prestamosPrendarios o tarjetas).",
    ),
    modo: rankingModeSchema
      .default("entidad")
      .describe(
        "Agrupación del ranking: entidad (una oferta extrema por entidad, default) u oferta (todas las ofertas publicadas).",
      ),
    orden: rankingOrderSchema
      .optional()
      .describe(
        "Dirección de ordenamiento: desc (mayor tasa primero, default en plazosFijos) o asc (menor costo primero, default en préstamos y tarjetas).",
      ),
    buscar: nonEmptyString
      .max(120)
      .optional()
      .describe(
        "Filtra resultados por entidad o nombre de producto (sin distinguir mayúsculas ni tildes). La valla de atípicos se calcula igualmente sobre la denominación completa.",
      ),
    limit: z
      .number()
      .int()
      .safe()
      .min(1)
      .max(500)
      .default(25)
      .describe(
        "Cantidad máxima de filas por corte de denominación (1 a 500, default 25).",
      ),
    incluirTasasCero: z
      .boolean()
      .default(false)
      .describe(
        "Si es true, conserva ofertas cuya tasa de orden es 0 (útil para plazos fijos UVA). Default false.",
      ),
    incluirValoresAtipicos: z
      .boolean()
      .default(false)
      .describe(
        "Si es true, mantiene valores atípicos en el ranking marcados con atipico=true en lugar de apartarlos a valoresDescartados. Default false.",
      ),
    denominacion: rankingDenominationSchema
      .default("pesos")
      .describe(
        "Moneda/unidad del ranking: pesos (default), uva, dolares, euros o todas (devuelve cortes separados en rankings).",
      ),
    plazoMinimoInvertirDesde: rankingTermDays
      .optional()
      .describe(
        "Solo para plazosFijos: cota inferior inclusiva del entero publicado en plazoMinimoInvertirDias (código 0–5 del BCRA, NO cantidad de días).",
      ),
    plazoMinimoInvertirHasta: rankingTermDays
      .optional()
      .describe(
        "Solo para plazosFijos: cota superior inclusiva del entero publicado en plazoMinimoInvertirDias (código 0–5 del BCRA, NO cantidad de días).",
      ),
    ...localeInput,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.plazoMinimoInvertirDesde !== undefined &&
      value.plazoMinimoInvertirHasta !== undefined &&
      value.plazoMinimoInvertirDesde > value.plazoMinimoInvertirHasta
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["plazoMinimoInvertirHasta"],
        message:
          "plazoMinimoInvertirHasta must be greater than or equal to plazoMinimoInvertirDesde",
      });
    }
    if (
      value.producto !== "plazosFijos" &&
      (value.plazoMinimoInvertirDesde !== undefined ||
        value.plazoMinimoInvertirHasta !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["producto"],
        message:
          "plazoMinimoInvertirDesde and plazoMinimoInvertirHasta only apply to plazosFijos, which publishes plazoMinimoInvertirDias",
      });
    }
  });

export const realRateInputSchema = z
  .object({
    tasaNominalAnual: z
      .number()
      .finite()
      .min(0)
      .max(1_000)
      .optional()
      .describe(
        "TNA porcentual anual a evaluar (0 a 1000). Si se omiten TNA y TEA, usa la serie 12 del BCRA (depósitos a 30 días) en la fecha de inicio. Mutuamente excluyente con tasaEfectivaAnual.",
      ),
    tasaEfectivaAnual: z
      .number()
      .finite()
      .min(0)
      .max(10_000)
      .optional()
      .describe(
        "TEA porcentual anual a evaluar (0 a 10000), por ejemplo la tasaEfectivaAnualMinima devuelta por get-bcra-ranking-tasas para plazosFijos. Mutuamente excluyente con tasaNominalAnual.",
      ),
    desde: isoDate
      .optional()
      .describe(
        "Fecha de inicio del plazo fijo en formato ISO YYYY-MM-DD (requiere hasta o plazoDias).",
      ),
    hasta: isoDate
      .optional()
      .describe(
        "Fecha de vencimiento en formato ISO YYYY-MM-DD (posterior a desde; requiere desde o plazoDias).",
      ),
    plazoDias: z
      .number()
      .int()
      .safe()
      .min(1)
      .max(3_000)
      .optional()
      .describe(
        "Duración del período en días calendario (1 a 3000). Sin fechas, calcula hacia atrás desde el último CER (default 30 días).",
      ),
    ...localeInput,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.desde && value.hasta && value.desde > value.hasta) {
      ctx.addIssue({
        code: "custom",
        path: ["hasta"],
        message: "End date must not be earlier than start date",
      });
    }
    if (value.desde && value.hasta && value.desde === value.hasta) {
      ctx.addIssue({
        code: "custom",
        path: ["hasta"],
        message: "The period must cover at least one day",
      });
    }
    if (
      value.desde &&
      value.hasta &&
      value.plazoDias !== undefined &&
      daysBetweenDates(value.desde, value.hasta) !== value.plazoDias
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["plazoDias"],
        message: "plazoDias must equal the number of days between desde and hasta",
      });
    }
    if (
      value.desde &&
      value.hasta &&
      value.plazoDias === undefined &&
      daysBetweenDates(value.desde, value.hasta) > 3_000
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["hasta"],
        message: "The period must not exceed 3000 days",
      });
    }
    if (value.desde && !value.hasta && value.plazoDias === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hasta"],
        message: "Provide hasta or plazoDias together with desde",
      });
    }
    if (value.hasta && !value.desde && value.plazoDias === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["desde"],
        message: "Provide desde or plazoDias together with hasta",
      });
    }
    if (value.tasaNominalAnual !== undefined && value.tasaEfectivaAnual !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["tasaEfectivaAnual"],
        message: "Provide either tasaNominalAnual or tasaEfectivaAnual, not both",
      });
    }
  });

export const snapshotInputSchema = z.object(localeInput).strict();

const observationSchema = z.object({
  fecha: isoDate,
  valor: z.number().finite(),
});

const contextValueSchema = z.union([z.string(), z.number(), z.null()]);

const plausibilityLimitSchema = z.object({
  grupo: z.string(),
  n: z.number().int().nonnegative(),
  escala: z.enum(["lineal", "logaritmica", "cota"]),
  metodo: z.enum(["z-modificado", "iqr", "desviacion-media", "cota"]),
  mediana: z.number().finite().nullable(),
  mad: z.number().finite().nullable(),
  inferior: z.number().finite(),
  superior: z.number().finite(),
});

const discardedRateSchema = z.object({
  codigoEntidad: z.number().int().positive(),
  descripcionEntidad: z.string(),
  nombreCorto: z.string().nullable(),
  nombreCompleto: z.string().nullable(),
  campo: z.string(),
  valor: z.number().finite(),
  denominacion: z.string().nullable(),
  denominacionInferida: z.boolean(),
  motivo: z.string(),
});

const rankingRowSchema = z.object({
  posicion: z.number().int().positive(),
  codigoEntidad: z.number().int().positive(),
  descripcionEntidad: z.string(),
  nombreCorto: z.string().nullable(),
  nombreCompleto: z.string().nullable(),
  fechaInformacion: z.string().nullable(),
  campoOrden: z.string(),
  tasas: z.record(z.string(), z.number()),
  contexto: z.record(z.string(), contextValueSchema),
  ofertasEntidad: z.number().int().positive().nullable(),
  denominacionInferida: z.boolean(),
  posibleInconsistenciaDenominacion: z.boolean(),
  motivoInconsistenciaDenominacion: z.string().nullable(),
  atipico: z.boolean(),
});

const rankingSliceSchema = z.object({
  denominacion: z.string(),
  implicita: z.boolean(),
  total: z.number().int().nonnegative(),
  truncado: z.boolean(),
  limitesPlausibilidad: z.array(plausibilityLimitSchema),
  valoresDescartados: z.array(discardedRateSchema),
  resultados: z.array(rankingRowSchema),
});

export const rankingResponseSchema = z.object({
  producto: rankingProductSchema,
  modo: rankingModeSchema,
  orden: rankingOrderSchema,
  campoOrden: z.string(),
  camposTasa: z.array(z.string()),
  criterio: z.string(),
  fuente: z.object({
    api: z.string(),
    path: z.string(),
  }),
  totalOfertas: z.number().int().nonnegative(),
  ofertasSinTasa: z.number().int().nonnegative(),
  ofertasTasaCero: z.number().int().nonnegative(),
  ofertasFueraDePlazo: z.number().int().nonnegative(),
  ofertasSinDenominacion: z.number().int().nonnegative(),
  ofertasOtraDenominacion: z.number().int().nonnegative(),
  ofertasDenominacionInferida: z.number().int().nonnegative(),
  excluyeTasasCero: z.boolean(),
  excluyeValoresAtipicos: z.boolean(),
  notaDenominacion: z.string(),
  filtros: z.object({
    incluirTasasCero: z.boolean(),
    incluirValoresAtipicos: z.boolean(),
    denominacion: rankingDenominationSchema,
    plazoMinimoInvertirDesde: z.number().int().nonnegative().nullable(),
    plazoMinimoInvertirHasta: z.number().int().nonnegative().nullable(),
  }),
  rankings: z.array(rankingSliceSchema),
  denominacionImplicita: z.boolean(),
  limitesPlausibilidad: z.array(plausibilityLimitSchema),
  valoresDescartados: z.array(discardedRateSchema),
  total: z.number().int().nonnegative(),
  truncado: z.boolean(),
  resultados: z.array(rankingRowSchema),
});

const seriesIdentitySchema = z.object({
  idVariable: z.number().int().positive(),
  descripcion: z.string(),
  categoria: z.string(),
  unidadExpresion: z.string(),
});

export const realRateResponseSchema = z.object({
  tasaNominalAnual: z.number().finite(),
  tasaEfectivaAnual: z.number().finite(),
  fuenteNominal: z.enum(["input", "input-tea", "serie"]),
  dias: z.number().int().positive(),
  baseDias: z.literal(365),
  desde: isoDate,
  hasta: isoDate,
  tasaNominalPeriodo: z.number().finite(),
  inflacionPeriodo: z.number().finite(),
  tasaRealPeriodo: z.number().finite(),
  tasaRealAnualizada: z.number().finite(),
  formula: z.string(),
  series: z.object({
    inflacion: seriesIdentitySchema.extend({
      desde: observationSchema,
      hasta: observationSchema,
    }),
    nominal: seriesIdentitySchema
      .extend({
        fecha: isoDate,
        valor: z.number().finite(),
      })
      .nullable(),
  }),
  nota: z.string(),
});

const indicatorSchema = z.object({
  idVariable: z.number().int().positive(),
  descripcion: z.string(),
  categoria: z.string(),
  unidadExpresion: z.string(),
  ultimo: observationSchema,
  anterior: observationSchema.nullable(),
  variacion: z.number().finite().nullable(),
  variacionPorcentual: z.number().finite().nullable(),
  fechaUltimaObservacion: isoDate,
  diasDesdeUltimaObservacion: z.number().int().safe(),
  vigente: z.boolean(),
  advertencia: z.string().nullable(),
});

const indicatorErrorSchema = z.object({
  idVariable: z.number().int().positive(),
  kind: z.string(),
  message: z.string(),
});

export const snapshotResponseSchema = z.object({
  fechaConsulta: isoDate,
  parcial: z.boolean(),
  indicadores: z.object({
    tipoCambio: indicatorSchema.nullable(),
    reservasInternacionales: indicatorSchema.nullable(),
    baseMonetaria: indicatorSchema.nullable(),
    tasaPolitica: indicatorSchema.nullable(),
  }),
  errores: z.record(z.string(), indicatorErrorSchema),
});
