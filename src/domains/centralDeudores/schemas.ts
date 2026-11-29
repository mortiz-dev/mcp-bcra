import { z } from "zod";
import { bcraResponseSchema } from "../../shared/http/responseSchema.js";
import { cuitCuilCdi, localeInput } from "../../shared/validation/common.js";

export const clientIdSchema = z
  .object({
    clientId: cuitCuilCdi.describe(
      "CUIT, CUIL o CDI de exactamente 11 dígitos numéricos sin guiones ni espacios (ej. 20123456786).",
    ),
    ...localeInput,
  })
  .strict();
export const centralDeudoresResponseSchema = bcraResponseSchema;
