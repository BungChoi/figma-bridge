#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BridgeHub } from './bridge-hub.js';
import { CliParseError, formatCliHelp, parseCliArgs } from './cli.js';
import { runDoctor } from './doctor.js';
import { readPackageVersion } from './paths.js';
import { createBridgeMcpServer } from './server.js';
import { runSetup } from './setup.js';

const PACKAGE_VERSION = readPackageVersion();

async function startStdioServer(): Promise<void> {
  const hub = new BridgeHub();
  await hub.start();

  const server = createBridgeMcpServer(hub, PACKAGE_VERSION);
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.error(`[figma-bridge] Received ${signal}, shutting down...`);
    try {
      await server.close();
      await hub.close();
    } catch (err) {
      console.error('[figma-bridge] Error during shutdown:', err);
    }
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await server.connect(transport);
  console.error('[figma-bridge] MCP stdio server ready.');
}

async function main(): Promise<void> {
  let command;
  try {
    command = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof CliParseError) {
      console.error(`[figma-bridge] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  switch (command.command) {
    case 'stdio': {
      await startStdioServer();
      return;
    }
    case 'help': {
      console.log(formatCliHelp());
      return;
    }
    case 'version': {
      console.log(PACKAGE_VERSION);
      return;
    }
    case 'setup': {
      const code = await runSetup(command);
      process.exitCode = code;
      return;
    }
    case 'doctor': {
      const code = await runDoctor(command);
      process.exitCode = code;
      return;
    }
  }
}

main().catch((err) => {
  console.error('[figma-bridge] Fatal startup error:', err);
  process.exit(1);
});
