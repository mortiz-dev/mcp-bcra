import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { createChequesApi } from "../domains/cheques/api.js";
import { createEstadisticasApi } from "../domains/estadisticas/api.js";
import { createEstadisticasCambiariasApi } from "../domains/estadisticasCambiarias/api.js";
import type { BcraHttpClient } from "../shared/http/bcraClient.js";

const PUBLIC_RESOURCE_CACHE_HINT = {
  ttlMs: 300_000,
  cacheScope: "public" as const,
};

const registerJsonResource = (
  server: McpServer,
  name: string,
  uri: string,
  metadata: { title: string; description: string },
  loader: (signal: AbortSignal) => Promise<unknown>,
): void => {
  server.registerResource(
    name,
    uri,
    {
      ...metadata,
      mimeType: "application/json",
      cacheHint: PUBLIC_RESOURCE_CACHE_HINT,
    },
    async (resourceUri: URL, ctx: ServerContext) => {
      const data = await loader(ctx.mcpReq.signal);
      return {
        contents: [
          {
            uri: resourceUri.href,
            mimeType: "application/json",
            text: JSON.stringify(data),
          },
        ],
      };
    },
  );
};

export const registerAllResources = (
  server: McpServer,
  client: BcraHttpClient,
): void => {
  const estadisticasCambiarias = createEstadisticasCambiariasApi(client);
  const cheques = createChequesApi(client);
  const estadisticas = createEstadisticasApi(client);

  registerJsonResource(
    server,
    "bcra-catalog-divisas",
    "bcra://catalog/divisas",
    {
      title: "Catálogo de divisas BCRA",
      description:
        "Maestro público de códigos de moneda (ISO 4217) publicados por Estadísticas Cambiarias del BCRA.",
    },
    (signal) => estadisticasCambiarias.getCurrencies({ signal }),
  );

  registerJsonResource(
    server,
    "bcra-catalog-entidades",
    "bcra://catalog/entidades",
    {
      title: "Padrón de entidades BCRA",
      description:
        "Listado público de entidades financieras y sus códigos publicado por el BCRA.",
    },
    (signal) => cheques.getEntities({ signal }),
  );

  registerJsonResource(
    server,
    "bcra-catalog-principales-variables",
    "bcra://catalog/principales-variables",
    {
      title: "Principales variables monetarias BCRA",
      description:
        "Catálogo de indicadores de Estadísticas Monetarias v4 bajo la categoría Principales Variables.",
    },
    (signal) =>
      estadisticas.getVariables(
        { categoria: "Principales Variables", limit: 100 },
        { signal },
      ),
  );
};

export default registerAllResources;
