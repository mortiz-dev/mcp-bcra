import { z } from "zod";
import { bcraResponseSchema } from "../../shared/http/responseSchema.js";
import { int32, localeInput } from "../../shared/validation/common.js";

export const transparenciaProductSchema = z.enum([
  "cajasAhorros",
  "paquetes",
  "plazosFijos",
  "prestamosPrendarios",
  "prestamosHipotecarios",
  "prestamosPersonales",
  "tarjetas",
]);

export type TransparenciaProduct = z.infer<typeof transparenciaProductSchema>;

export const transparenciaProductInputSchema = z
  .object({
    producto: transparenciaProductSchema.describe(
      "Producto del régimen de Transparencia del BCRA a consultar.",
    ),
    codigoEntidad: int32
      .optional()
      .describe(
        "Código numérico de entidad financiera para filtrar el producto. Si se omite, devuelve todas las entidades.",
      ),
    ...localeInput,
  })
  .strict();
export const transparenciaResponseSchema = bcraResponseSchema;
