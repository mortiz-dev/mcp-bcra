import { McpServer } from "@modelcontextprotocol/server";
import { manifest } from "./manifest.js";
import { registerAllPrompts } from "./mcp/registerPrompts.js";
import { registerAllResources } from "./mcp/registerResources.js";
import { type BcraHttpClient, createBcraHttpClient } from "./shared/http/bcraClient.js";
import registerAllTools from "./tools/registerAllTools.js";

export type CreateServerOptions = {
  client?: BcraHttpClient;
};

export const createServer = (options: CreateServerOptions = {}): McpServer => {
  const server = new McpServer(
    {
      name: manifest.name,
      title: manifest.title,
      version: manifest.version,
      description: manifest.description,
    },
    { instructions: manifest.instructions },
  );
  const client = options.client ?? createBcraHttpClient();

  registerAllTools(server, client);
  registerAllResources(server, client);
  registerAllPrompts(server);
  return server;
};

export default createServer;
