import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DEFAULT_BRIDGE_PORT } from '@figma-bridge/shared';

export const GEMINI_MCP_SERVER_NAME = 'figma-bridge';

export interface McpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export class SettingsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function buildMcpServerEntry(entrypointPath: string, port?: number): McpServerEntry {
  const entry: McpServerEntry = {
    command: 'node',
    args: [entrypointPath],
  };

  if (port !== undefined && port !== DEFAULT_BRIDGE_PORT) {
    entry.env = {
      FIGMA_BRIDGE_PORT: String(port),
    };
  }

  return entry;
}

export interface MergeSettingsResult {
  formattedJson: string;
  previousEntry: unknown;
}

export function mergeGeminiSettings(
  rawContent: string | null,
  entry: McpServerEntry,
): MergeSettingsResult {
  let root: Record<string, unknown> = {};

  if (rawContent !== null && rawContent.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new SettingsError(
        'INVALID_SETTINGS_JSON',
        `Existing settings.json contains invalid JSON (${detail}). Refusing to overwrite.`,
      );
    }

    if (!isPlainObject(parsed)) {
      throw new SettingsError(
        'INVALID_SETTINGS_SHAPE',
        'Existing settings.json root must be a JSON object. Refusing to overwrite.',
      );
    }

    root = { ...parsed };
  }

  const existingMcpServers = root.mcpServers;
  if (existingMcpServers !== undefined && !isPlainObject(existingMcpServers)) {
    throw new SettingsError(
      'INVALID_SETTINGS_SHAPE',
      'Existing settings.json "mcpServers" field must be a JSON object. Refusing to overwrite.',
    );
  }

  const mcpServers: Record<string, unknown> = existingMcpServers ? { ...existingMcpServers } : {};
  const previousEntry = mcpServers[GEMINI_MCP_SERVER_NAME];
  mcpServers[GEMINI_MCP_SERVER_NAME] = entry;
  root.mcpServers = mcpServers;

  return {
    formattedJson: `${JSON.stringify(root, null, 2)}\n`,
    previousEntry,
  };
}

export interface UpsertSettingsResult {
  settingsPath: string;
  backupPath: string | null;
  created: boolean;
  replacedExistingEntry: boolean;
}

export async function upsertGeminiSettingsFile(
  settingsPath: string,
  entry: McpServerEntry,
): Promise<UpsertSettingsResult> {
  let existingRaw: string | null = null;
  let existed = false;

  try {
    existingRaw = await readFile(settingsPath, 'utf8');
    existed = true;
  } catch (err) {
    const errno = err as NodeJS.ErrnoException;
    if (errno.code !== 'ENOENT') {
      throw err;
    }
  }

  const { formattedJson, previousEntry } = mergeGeminiSettings(existingRaw, entry);

  await mkdir(dirname(settingsPath), { recursive: true });

  let backupPath: string | null = null;
  if (existed && existingRaw !== null) {
    backupPath = `${settingsPath}.bak`;
    await writeFile(backupPath, existingRaw, 'utf8');
  }

  await writeFile(settingsPath, formattedJson, 'utf8');

  return {
    settingsPath,
    backupPath,
    created: !existed,
    replacedExistingEntry: previousEntry !== undefined,
  };
}

export interface GeminiSettingsInspection {
  settingsPath: string;
  exists: boolean;
  validJson: boolean;
  validShape: boolean;
  entry: {
    command?: string;
    args?: string[];
    env?: Record<string, string>;
  } | null;
  error?: string;
}

export async function inspectGeminiSettings(
  settingsPath: string,
): Promise<GeminiSettingsInspection> {
  let raw: string;
  try {
    raw = await readFile(settingsPath, 'utf8');
  } catch (err) {
    const errno = err as NodeJS.ErrnoException;
    if (errno.code === 'ENOENT') {
      return {
        settingsPath,
        exists: false,
        validJson: false,
        validShape: false,
        entry: null,
        error: 'File does not exist.',
      };
    }
    return {
      settingsPath,
      exists: true,
      validJson: false,
      validShape: false,
      entry: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      settingsPath,
      exists: true,
      validJson: false,
      validShape: false,
      entry: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      settingsPath,
      exists: true,
      validJson: true,
      validShape: false,
      entry: null,
      error: 'Root value is not a JSON object.',
    };
  }

  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    return {
      settingsPath,
      exists: true,
      validJson: true,
      validShape: false,
      entry: null,
      error: '"mcpServers" is not a JSON object.',
    };
  }

  const mcpServers = isPlainObject(parsed.mcpServers) ? parsed.mcpServers : {};
  const rawEntry = mcpServers[GEMINI_MCP_SERVER_NAME];
  if (!isPlainObject(rawEntry)) {
    return {
      settingsPath,
      exists: true,
      validJson: true,
      validShape: true,
      entry: null,
      error: `Missing mcpServers["${GEMINI_MCP_SERVER_NAME}"] entry.`,
    };
  }

  const command = typeof rawEntry.command === 'string' ? rawEntry.command : undefined;
  const args = Array.isArray(rawEntry.args)
    ? rawEntry.args.filter((item): item is string => typeof item === 'string')
    : undefined;

  let env: Record<string, string> | undefined;
  if (isPlainObject(rawEntry.env)) {
    env = {};
    for (const [k, v] of Object.entries(rawEntry.env)) {
      if (typeof v === 'string') {
        env[k] = v;
      }
    }
  }

  return {
    settingsPath,
    exists: true,
    validJson: true,
    validShape: true,
    entry: { command, args, env },
  };
}
