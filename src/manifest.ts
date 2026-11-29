export const manifest = {
  name: "mcp-bcra",
  title: "BCRA MCP",
  version: "2.0.0",
  description:
    "Servidor Model Context Protocol de solo lectura para APIs públicas del BCRA",
  instructions:
    "Servidor MCP de solo lectura para APIs públicas del BCRA; no provee asesoramiento financiero ni crediticio. Preferí las herramientas de análisis (get-bcra-ranking-tasas, get-bcra-tasa-real-plazo-fijo, get-bcra-snapshot-macro) frente a endpoints crudos para comparaciones o síntesis. Unidades clave: plazosFijos en Transparencia informa TEA mínima (no TNA), y get-bcra-tasa-real-plazo-fijo acepta tanto tasaNominalAnual (TNA) como tasaEfectivaAnual (TEA) para componer directo con el ranking; el dólar del BCRA es el tipo de cambio oficial (no blue, MEP ni CCL). Privacidad: las consultas por CUIT/CUIL/CDI (clientId de 11 dígitos sin guiones ni dígito verificador inválido) devuelven datos financieros personales y no deben usarse para decisiones crediticias automatizadas.",
} as const;
