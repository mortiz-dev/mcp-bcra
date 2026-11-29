import { z } from "zod";
import { bcraResponseSchema } from "../../shared/http/responseSchema.js";
import {
  boundedOffset,
  isoDate,
  localeInput,
  nonEmptyString,
  positiveInt,
  validateDateRange,
} from "../../shared/validation/common.js";

const statisticsFilters = {
  idVariable: positiveInt
    .max(2_147_483_647)
    .optional()
    .describe(
      "Identificador numérico entero positivo de la variable monetaria en Estadísticas v4.",
    ),
  categoria: nonEmptyString
    .optional()
    .describe("Filtro exacto por categoría de variable (ej. Principales Variables)."),
  tipoSerie: nonEmptyString
    .optional()
    .describe("Filtro por tipo de serie (ej. Saldos, Promedios)."),
  periodicidad: nonEmptyString
    .optional()
    .describe("Filtro por periodicidad de publicación (ej. D, M)."),
  unidadExpresion: nonEmptyString
    .optional()
    .describe("Filtro por unidad de expresión de la variable."),
};

export const variablesSchema = z
  .object({
    ...statisticsFilters,
    limit: z
      .number()
      .int()
      .safe()
      .min(1)
      .max(1_000)
      .optional()
      .describe("Cantidad máxima de resultados por página (1 a 1000)."),
    offset: boundedOffset
      .optional()
      .describe("Desplazamiento inicial para paginación (entero >= 0)."),
    ...localeInput,
  })
  .strict();

export const varHistorySchema = z
  .object({
    idVariable: positiveInt
      .max(2_147_483_647)
      .describe(
        "Identificador numérico entero positivo de la variable monetaria en Estadísticas v4.",
      ),
    desde: isoDate
      .optional()
      .describe("Fecha de inicio del rango en formato ISO YYYY-MM-DD (inclusive)."),
    hasta: isoDate
      .optional()
      .describe(
        "Fecha de fin del rango en formato ISO YYYY-MM-DD (inclusive, no anterior a desde).",
      ),
    limit: z
      .number()
      .int()
      .safe()
      .min(1)
      .max(3_000)
      .optional()
      .describe("Cantidad máxima de resultados por página (1 a 3000)."),
    offset: boundedOffset
      .optional()
      .describe("Desplazamiento inicial para paginación (entero >= 0)."),
    ...localeInput,
  })
  .strict()
  .superRefine(validateDateRange);

export const methodologySchema = z
  .object({
    idVariable: positiveInt
      .max(2_147_483_647)
      .optional()
      .describe(
        "Identificador numérico entero positivo de la variable monetaria en Estadísticas v4.",
      ),
    limit: z
      .number()
      .int()
      .safe()
      .min(1)
      .max(1_000)
      .optional()
      .describe("Cantidad máxima de resultados por página (1 a 1000)."),
    offset: boundedOffset
      .optional()
      .describe("Desplazamiento inicial para paginación (entero >= 0)."),
    ...localeInput,
  })
  .strict();

export const estadisticasResponseSchema = bcraResponseSchema;
