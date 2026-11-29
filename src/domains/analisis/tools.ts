import type { McpServer } from "@modelcontextprotocol/server";
import { registerMcpTool } from "../../shared/mcp/registerTool.js";
import type { AnalisisApi } from "./api.js";
import {
  rankingInputSchema,
  rankingResponseSchema,
  realRateInputSchema,
  realRateResponseSchema,
  snapshotInputSchema,
  snapshotResponseSchema,
} from "./schemas.js";

export const registerAnalisisTools = (server: McpServer, api: AnalisisApi): void => {
  registerMcpTool(
    server,
    "get-bcra-ranking-tasas",
    {
      title: "Ranking de tasas por entidad",
      description:
        "Úsala para comparar bancos: quién paga más en plazos fijos (TEA mínima) o cobra menos en préstamos (CFT/TEA máxima) o tarjetas (TEA financiación). Ordena una denominación a la vez (default pesos; todas separa por moneda en rankings), excluye ceros y aparta valores atípicos a valoresDescartados (cota mínima 1 en préstamos/tarjetas es atípica). En plazos fijos infiere moneda del nombre si falta y plazoMinimoInvertirDias es un código entero del BCRA, no días. No filtra por tipo de entidad.",
      inputSchema: rankingInputSchema,
      dataSchema: rankingResponseSchema,
    },
    ({ idioma, ...params }, context) =>
      api.rankRates(params, { idioma, signal: context.mcpReq.signal }),
  );

  registerMcpTool(
    server,
    "get-bcra-tasa-real-plazo-fijo",
    {
      title: "Tasa real de un plazo fijo",
      description:
        "Úsala para saber si un plazo fijo le gana a la inflación. Compara una TNA o una TEA (por ejemplo tasaEfectivaAnualMinima de get-bcra-ranking-tasas), o bien la referencia de depósitos a 30 días (serie 12), con la inflación medida por el CER (serie 30) en un período. Devuelve nominal, efectiva anual, inflación, tasa real, series y fórmula. No usa el IPC mensual ni TAMAR ni BADLAR.",
      inputSchema: realRateInputSchema,
      dataSchema: realRateResponseSchema,
    },
    ({ idioma, ...params }, context) =>
      api.realFixedTermRate(params, { idioma, signal: context.mcpReq.signal }),
  );

  registerMcpTool(
    server,
    "get-bcra-snapshot-macro",
    {
      title: "Snapshot macro diario",
      description:
        "Úsala para el dólar oficial de hoy, las reservas, la base monetaria y la tasa de política. Resume el tipo de cambio mayorista de referencia (serie 5), las reservas internacionales (serie 1), la base monetaria (serie 15) y la tasa de política monetaria (serie 160, TNA). Cada indicador trae la fecha de la última observación, los días desde esa fecha, el valor anterior, la variación y vigente (true si la última observación tiene como máximo 21 días). La serie 160 está discontinuada aguas arriba: el BCRA dejó de actualizarla el 2025-07-10. Esta tool no la sustituye por TAMAR, BADLAR ni tasas de pases.",
      inputSchema: snapshotInputSchema,
      dataSchema: snapshotResponseSchema,
    },
    ({ idioma }, context) =>
      api.macroSnapshot({ idioma, signal: context.mcpReq.signal }),
  );
};

export default registerAnalisisTools;
