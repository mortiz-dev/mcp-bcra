import { z } from "zod";
import { bcraResponseSchema } from "../../shared/http/responseSchema.js";
import {
  boundedOffset,
  currencyCode,
  isoDate,
  localeInput,
} from "../../shared/validation/common.js";

export const emptyFxInputSchema = z.object(localeInput).strict();

export const fxQuotesSchema = z
  .object({
    fecha: isoDate
      .optional()
      .describe(
        "Fecha de cotización en formato ISO YYYY-MM-DD. Si se omite, devuelve la última disponible.",
      ),
    ...localeInput,
  })
  .strict();

export const fxQuoteByCurrencySchema = z
  .object({
    codMoneda: currencyCode.describe(
      "Código ISO 4217 de 3 letras mayúsculas (ej. USD, EUR, BRL; ver get-bcra-fx-currencies).",
    ),
    fechadesde: isoDate
      .optional()
      .describe("Fecha de inicio de la serie cambiaria en formato ISO YYYY-MM-DD."),
    fechahasta: isoDate
      .optional()
      .describe(
        "Fecha de fin de la serie cambiaria en formato ISO YYYY-MM-DD (no anterior a fechadesde).",
      ),
    limit: z
      .number()
      .int()
      .safe()
      .min(10)
      .max(1_000)
      .optional()
      .describe("Cantidad máxima de registros por página (10 a 1000)."),
    offset: boundedOffset
      .optional()
      .describe("Desplazamiento inicial para paginación (entero >= 0)."),
    ...localeInput,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.fechadesde && value.fechahasta && value.fechadesde > value.fechahasta) {
      ctx.addIssue({
        code: "custom",
        path: ["fechahasta"],
        message: "End date must not be earlier than start date",
      });
    }
  });

export const estadisticasCambiariasResponseSchema = bcraResponseSchema;
