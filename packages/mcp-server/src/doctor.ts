import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { DEFAULT_BRIDGE_PORT } from '@figma-bridge/shared';
import {
  findFigmaAppPath,
  inspectPluginAssets,
  parseStrictPort,
  resolveGeminiSettingsPath,
  type PluginAssetsInfo,
} from './paths.js';
import { inspectGeminiSettings, type GeminiSettingsInspection } from './settings.js';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckResult {
  id: string;
  label: string;
  status: DoctorCheckStatus;
  detail: string;
}

export interface DoctorOptions {
  port?: number;
  settingsPath?: string;
  json: boolean;
}

export type PortProbeResult =
  | { available: true }
  | { available: false; code?: string; message: string };

export interface DoctorDeps {
  nodeVersion: string;
  platform: NodeJS.Platform;
  envPort?: string;
  settingsPath: string;
  fileExists: (path: string) => boolean;
  inspectSettings: (settingsPath: string) => Promise<GeminiSettingsInspection>;
  inspectPlugin: () => Promise<PluginAssetsInfo>;
  findFigmaApp: () => string | null;
  probePort: (port: number, host: string) => Promise<PortProbeResult>;
  log: (line: string) => void;
}

export async function probeLoopbackPort(
  port: number,
  host = '127.0.0.1',
): Promise<PortProbeResult> {
  return await new Promise<PortProbeResult>((resolve) => {
    const server = createServer();
    server.unref();

    server.once('error', (err: NodeJS.ErrnoException) => {
      resolve({
        available: false,
        code: err.code,
        message: err.message,
      });
    });

    server.listen({ host, port }, () => {
      server.close((closeErr) => {
        if (closeErr) {
          resolve({
            available: false,
            message: closeErr.message,
          });
          return;
        }
        resolve({ available: true });
      });
    });
  });
}

export function createDefaultDoctorDeps(options: DoctorOptions): DoctorDeps {
  return {
    nodeVersion: process.versions.node,
    platform: process.platform,
    envPort: process.env.FIGMA_BRIDGE_PORT,
    settingsPath: options.settingsPath ?? resolveGeminiSettingsPath(),
    fileExists: existsSync,
    inspectSettings: inspectGeminiSettings,
    inspectPlugin: () => inspectPluginAssets(),
    findFigmaApp: () => findFigmaAppPath(),
    probePort: probeLoopbackPort,
    log: (line) => console.log(line),
  };
}

function parsePortString(raw: string | undefined): number | null {
  return raw ? parseStrictPort(raw) : null;
}

export async function runDoctor(
  options: DoctorOptions,
  depsOverride: Partial<DoctorDeps> = {},
): Promise<number> {
  const deps: DoctorDeps = {
    ...createDefaultDoctorDeps(options),
    ...depsOverride,
  };

  const checks: DoctorCheckResult[] = [];

  // 1. Node.js version
  const major = Number.parseInt(deps.nodeVersion.split('.')[0] ?? '0', 10);
  if (Number.isInteger(major) && major >= 20) {
    checks.push({
      id: 'node-version',
      label: 'Node.js version',
      status: 'pass',
      detail: `v${deps.nodeVersion} (>= 20 required)`,
    });
  } else {
    checks.push({
      id: 'node-version',
      label: 'Node.js version',
      status: 'fail',
      detail: `v${deps.nodeVersion} found, but Node.js >= 20 is required`,
    });
  }

  // 2. Gemini CLI settings.json
  const settings = await deps.inspectSettings(deps.settingsPath);
  let settingsPort: number | null = null;

  if (!settings.exists) {
    checks.push({
      id: 'gemini-settings',
      label: 'Gemini CLI config',
      status: 'fail',
      detail: `${settings.settingsPath} not found. Run "figma-bridge setup".`,
    });
  } else if (!settings.validJson || !settings.validShape || !settings.entry) {
    checks.push({
      id: 'gemini-settings',
      label: 'Gemini CLI config',
      status: 'fail',
      detail: `${settings.settingsPath}: ${settings.error ?? 'Invalid configuration'}`,
    });
  } else {
    const command = settings.entry.command;
    const entrypoint = settings.entry.args?.[0];
    const configuredPortRaw = settings.entry.env?.FIGMA_BRIDGE_PORT;
    const configuredPort = parsePortString(configuredPortRaw);

    if (!command || command.trim().length === 0) {
      checks.push({
        id: 'gemini-settings',
        label: 'Gemini CLI config',
        status: 'fail',
        detail: `${settings.settingsPath} mcpServers["figma-bridge"] is missing a valid "command" field.`,
      });
    } else if (configuredPortRaw !== undefined && configuredPort === null) {
      checks.push({
        id: 'gemini-settings',
        label: 'Gemini CLI config',
        status: 'fail',
        detail: `${settings.settingsPath} has invalid FIGMA_BRIDGE_PORT "${configuredPortRaw}"`,
      });
    } else if (command === 'node' && (!entrypoint || !deps.fileExists(entrypoint))) {
      checks.push({
        id: 'gemini-settings',
        label: 'Gemini CLI config',
        status: 'fail',
        detail: `Configured entrypoint not found: ${entrypoint ?? '(missing args[0])'}`,
      });
    } else {
      settingsPort = configuredPort;
      checks.push({
        id: 'gemini-settings',
        label: 'Gemini CLI config',
        status: 'pass',
        detail: `${settings.settingsPath} -> ${command} ${(settings.entry.args ?? []).join(' ')}`.trim(),
      });
    }
  }

  const targetPort =
    options.port ??
    settingsPort ??
    parsePortString(deps.envPort) ??
    DEFAULT_BRIDGE_PORT;

  // 3. Plugin bundle assets
  const plugin = await deps.inspectPlugin();
  if (!plugin.manifestPath || plugin.missingFiles.length > 0) {
    checks.push({
      id: 'plugin-bundle',
      label: 'Figma plugin bundle',
      status: 'fail',
      detail: `Missing ${plugin.missingFiles.join(', ')} in ${plugin.pluginDir ?? '(unresolved)'}`,
    });
  } else {
    const expectedDomain = `ws://localhost:${targetPort}`;
    if (!plugin.devAllowedDomains.includes(expectedDomain)) {
      checks.push({
        id: 'plugin-bundle',
        label: 'Figma plugin bundle',
        status: 'warn',
        detail: `${plugin.manifestPath} exists, but devAllowedDomains does not include ${expectedDomain}`,
      });
    } else {
      checks.push({
        id: 'plugin-bundle',
        label: 'Figma plugin bundle',
        status: 'pass',
        detail: `${plugin.manifestPath} (code.js & ui.html present)`,
      });
    }
  }

  // 4. WebSocket port availability on 127.0.0.1
  const probe = await deps.probePort(targetPort, '127.0.0.1');
  if (probe.available) {
    checks.push({
      id: 'bridge-port',
      label: 'Bridge WebSocket port',
      status: 'pass',
      detail: `127.0.0.1:${targetPort} is available`,
    });
  } else if (probe.code === 'EADDRINUSE') {
    checks.push({
      id: 'bridge-port',
      label: 'Bridge WebSocket port',
      status: 'warn',
      detail: `127.0.0.1:${targetPort} is in use (an active figma-bridge session may already be running)`,
    });
  } else {
    checks.push({
      id: 'bridge-port',
      label: 'Bridge WebSocket port',
      status: 'fail',
      detail: `Failed to probe 127.0.0.1:${targetPort}: ${probe.message}`,
    });
  }

  // 5. Figma Desktop app (macOS)
  if (deps.platform === 'darwin') {
    const figmaApp = deps.findFigmaApp();
    if (figmaApp) {
      checks.push({
        id: 'figma-desktop',
        label: 'Figma Desktop',
        status: 'pass',
        detail: figmaApp,
      });
    } else {
      checks.push({
        id: 'figma-desktop',
        label: 'Figma Desktop',
        status: 'warn',
        detail: 'Figma.app not found in /Applications or ~/Applications',
      });
    }
  }

  const hasFailures = checks.some((check) => check.status === 'fail');

  if (options.json) {
    deps.log(
      JSON.stringify(
        {
          ok: !hasFailures,
          port: targetPort,
          checks,
        },
        null,
        2,
      ),
    );
  } else {
    deps.log('Figma Local Bridge — Doctor');
    deps.log('');
    for (const check of checks) {
      const badge =
        check.status === 'pass' ? '[PASS]' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
      deps.log(`${badge} ${check.label}: ${check.detail}`);
    }
    deps.log('');
    deps.log(
      hasFailures
        ? 'Doctor found issues that need attention.'
        : 'All required checks passed.',
    );
  }

  return hasFailures ? 1 : 0;
}
