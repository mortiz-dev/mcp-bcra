import { z } from "zod";
import { bcraResponseSchema } from "../../shared/http/responseSchema.js";
import {
  chequeNumber,
  cuitCuilCdi,
  int32,
  localeInput,
} from "../../shared/validation/common.js";

export const clientIdSchema = z
  .object({
    clientId: cuitCuilCdi.describe(
      "CUIT, CUIL o CDI de exactamente 11 dígitos numéricos sin guiones ni espacios (ej. 20123456786).",
    ),
    ...localeInput,
  })
  .strict();
export const emptyChequesInputSchema = z.object(localeInput).strict();
export const reportedCheckSchema = z
  .object({
    codigoEntidad: int32.describe(
      "Código numérico de entidad financiera publicado por el BCRA (ver get-bcra-entities).",
    ),
    numeroCheque: chequeNumber.describe(
      "Número de cheque como cadena numérica de hasta 19 dígitos.",
    ),
    ...localeInput,
  })
  .strict();
export const chequesResponseSchema = bcraResponseSchema;
