import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cuitCuilCdi } from "../shared/validation/common.js";

const compareFixedTermArgsSchema = z.object({
  denominacion: z
    .enum(["pesos", "uva", "dolares", "euros"])
    .optional()
    .describe("Moneda del plazo fijo a comparar (default pesos)."),
  plazoDias: z
    .string()
    .regex(/^[1-9]\d{0,3}$/, "Debe ser un entero positivo de 1 a 3000")
    .refine((value) => Number(value) <= 3_000, {
      message: "Debe ser <= 3000 días",
    })
    .optional()
    .describe(
      "Plazo en días calendario para evaluar contra CER (1 a 3000, default 30).",
    ),
});

const cuitInquiryArgsSchema = z.object({
  clientId: cuitCuilCdi.describe(
    "CUIT, CUIL o CDI válido de 11 dígitos sin guiones (Módulo 11).",
  ),
});

export const registerAllPrompts = (server: McpServer): void => {
  server.registerPrompt(
    "comparar-plazo-fijo-vs-cer",
    {
      title: "Comparar plazo fijo vs inflación CER",
      description:
        "Obtiene el ranking de plazos fijos por denominación. Para ofertas en pesos, compara la mejor TEA con la inflación medida por CER.",
      argsSchema: compareFixedTermArgsSchema,
    },
    ({ denominacion, plazoDias }) => {
      const currency = denominacion ?? "pesos";
      const days = plazoDias ? Number(plazoDias) : 30;
      const comparison =
        currency === "pesos"
          ? [
              `3. Pasá la mejor TEA como \`tasaEfectivaAnual\` a \`get-bcra-tasa-real-plazo-fijo\` con \`plazoDias: ${days}\`.`,
              "4. Presentá entidad, TEA, TNA equivalente, inflación del período y tasa real del período y anualizada.",
            ]
          : [
              `3. Presentá la entidad y la TEA en la denominación elegida. Explicá que para comparar el rendimiento en pesos con el CER de los últimos ${days} días se necesita la variación del ${currency === "uva" ? "valor de la UVA" : "tipo de cambio"} durante ese período.`,
            ];
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                `Compará las ofertas vigentes de plazo fijo en "${currency}".`,
                `1. Llamá a \`get-bcra-ranking-tasas\` con \`producto: "plazosFijos"\` y \`denominacion: "${currency}"\`${currency === "uva" ? " e `incluirTasasCero: true`" : ""}.`,
                `2. Tomá la mejor \`tasaEfectivaAnualMinima\` del ranking (recordá que Transparencia publica TEA, no TNA) y revisá \`valoresDescartados\` si hubo atípicos.`,
                ...comparison,
                "Aclará que la información no constituye asesoramiento financiero.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "resumen-macro-hoy",
    {
      title: "Panorama macro diario del BCRA",
      description:
        "Genera un resumen ejecutivo de dólar oficial, reservas internacionales, base monetaria y tasa de política monetaria.",
    },
    () => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Elaborá un resumen macroeconómico diario usando exclusivamente los datos oficiales del BCRA:",
              "1. Llamá a `get-bcra-snapshot-macro`.",
              "2. Informá cada indicador disponible (`tipoCambio`, `reservasInternacionales`, `baseMonetaria`, `tasaPolitica`) con su último valor, fecha de observación, variación respecto al dato anterior y estado de vigencia (`vigente` / `advertencia`).",
              "3. Si `parcial` es `true`, indicá explícitamente qué serie falló según `errores`. Si `tasaPolitica` (serie 160) muestra atraso por discontinuación aguas arriba, mencioná la advertencia sin sustituirla por otra serie.",
              "4. Aclarar explícitamente que el tipo de cambio publicado es el dólar oficial mayorista de referencia (no blue, MEP ni CCL).",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "consulta-integral-cuit",
    {
      title: "Consulta crediticia integral por CUIT/CUIL/CDI",
      description:
        "Flujo de solo lectura para consultar situación actual, historial de deudas y cheques rechazados de un CUIT/CUIL/CDI.",
      argsSchema: cuitInquiryArgsSchema,
    },
    ({ clientId }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `Consultá la información pública publicada por el BCRA para la identificación ${clientId}:`,
              `1. Ejecutá en paralelo \`get-bcra-client-central-deudores\`, \`get-bcra-client-central-deudores-historical\` y \`get-bcra-client-cheques-rechazados\` con \`clientId: "${clientId}"\`.`,
              "2. Si alguno de los endpoints devuelve HTTP 404, interpretalo como ausencia de registros publicados para esa consulta (no como falla del sistema).",
              "3. Resumí la situación crediticia actual, evolución histórica y eventuales cheques rechazados minimizando la exposición innecesaria de datos personales.",
              "4. Aclarar explícitamente que la información es meramente informativa de fuentes públicas del BCRA y no debe utilizarse para tomar decisiones crediticias, legales o adversas de forma automática.",
            ].join("\n"),
          },
        },
      ],
    }),
  );
};

export default registerAllPrompts;
