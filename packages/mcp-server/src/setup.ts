import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { DEFAULT_BRIDGE_PORT } from '@figma-bridge/shared';
import {
  findFigmaAppPath,
  inspectPluginAssets,
  resolveGeminiSettingsPath,
  resolveServerEntrypoint,
  type PluginAssetsInfo,
} from './paths.js';
import {
  buildMcpServerEntry,
  SettingsError,
  upsertGeminiSettingsFile,
  type UpsertSettingsResult,
} from './settings.js';

const execFileAsync = promisify(execFile);

export interface SetupOptions {
  yes: boolean;
  skipFigmaCheck: boolean;
  port?: number;
  settingsPath?: string;
}

export interface SetupDeps {
  platform: NodeJS.Platform;
  isInteractiveTty: boolean;
  entrypointPath: string;
  settingsPath: string;
  fileExists: (path: string) => boolean;
  findFigmaApp: () => string | null;
  inspectPlugin: () => Promise<PluginAssetsInfo>;
  upsertSettings: (
    settingsPath: string,
    entrypointPath: string,
    port?: number,
  ) => Promise<UpsertSettingsResult>;
  isBrewAvailable: () => Promise<boolean>;
  installFigmaWithBrew: () => Promise<boolean>;
  copyToClipboard: (text: string) => Promise<boolean>;
  revealInFinder: (targetPath: string) => Promise<boolean>;
  confirm: (question: string, defaultYes?: boolean) => Promise<boolean>;
  log: (line: string) => void;
  error: (line: string) => void;
}

async function defaultConfirm(question: string, defaultYes = false): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return defaultYes;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultYes ? ' [Y/n] ' : ' [y/N] ';
    const answer = (await rl.question(`${question}${suffix}`)).trim().toLowerCase();
    if (!answer) {
      return defaultYes;
    }
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

async function defaultIsBrewAvailable(): Promise<boolean> {
  try {
    await execFileAsync('brew', ['--version']);
    return true;
  } catch {
    return false;
  }
}

async function defaultInstallFigmaWithBrew(): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = spawn('brew', ['install', '--cask', 'figma'], {
      stdio: 'inherit',
    });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

async function defaultCopyToClipboard(text: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
    child.stdin.end(text);
  });
}

async function defaultRevealInFinder(targetPath: string): Promise<boolean> {
  try {
    await execFileAsync('open', ['-R', targetPath]);
    return true;
  } catch {
    return false;
  }
}

export function createDefaultSetupDeps(options: SetupOptions): SetupDeps {
  return {
    platform: process.platform,
    isInteractiveTty: Boolean(process.stdin.isTTY),
    entrypointPath: resolveServerEntrypoint(),
    settingsPath: options.settingsPath ?? resolveGeminiSettingsPath(),
    fileExists: existsSync,
    findFigmaApp: () => findFigmaAppPath(),
    inspectPlugin: () => inspectPluginAssets(),
    upsertSettings: (settingsPath, entrypointPath, port) =>
      upsertGeminiSettingsFile(settingsPath, buildMcpServerEntry(entrypointPath, port)),
    isBrewAvailable: defaultIsBrewAvailable,
    installFigmaWithBrew: defaultInstallFigmaWithBrew,
    copyToClipboard: defaultCopyToClipboard,
    revealInFinder: defaultRevealInFinder,
    confirm: defaultConfirm,
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

export async function runSetup(
  options: SetupOptions,
  depsOverride: Partial<SetupDeps> = {},
): Promise<number> {
  const deps: SetupDeps = {
    ...createDefaultSetupDeps(options),
    ...depsOverride,
  };

  const targetPort = options.port ?? DEFAULT_BRIDGE_PORT;

  deps.log('Figma Local Bridge — Setup');
  deps.log('');

  // 1. Validate plugin bundle completeness before modifying settings.json
  const plugin = await deps.inspectPlugin();
  if (!plugin.manifestPath || plugin.missingFiles.length > 0) {
    const location = plugin.pluginDir ?? '(not found)';
    deps.error(
      `[ERROR] Figma plugin bundle is incomplete in ${location}. Missing: ${plugin.missingFiles.join(', ')}`,
    );
    deps.error('        Run "npm run build" to generate dist/code.js and dist/ui.html.');
    return 1;
  }

  // 2. Configure Gemini CLI settings.json
  try {
    const result = await deps.upsertSettings(
      deps.settingsPath,
      deps.entrypointPath,
      options.port,
    );
    const action = result.created
      ? 'Created'
      : result.replacedExistingEntry
        ? 'Updated'
        : 'Merged';
    deps.log(`[OK] ${action} Gemini CLI MCP config: ${result.settingsPath}`);
    if (result.backupPath) {
      deps.log(`     Backup saved at: ${result.backupPath}`);
    }
    if (!deps.fileExists(deps.entrypointPath)) {
      deps.log(
        `[WARN] MCP server build not found at ${deps.entrypointPath}. Run "npm run build" before starting Gemini CLI.`,
      );
    }
  } catch (err) {
    if (err instanceof SettingsError) {
      deps.error(`[ERROR] ${err.message}`);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      deps.error(`[ERROR] Failed to update ${deps.settingsPath}: ${msg}`);
    }
    return 1;
  }

  // 3. Check Figma Desktop on macOS
  if (options.skipFigmaCheck) {
    deps.log('[SKIP] Skipped Figma Desktop check (--skip-figma-check).');
  } else if (deps.platform !== 'darwin') {
    deps.log(
      `[INFO] Figma Desktop auto-detection is macOS-only (current platform: ${deps.platform}). Ensure Figma Desktop is installed.`,
    );
  } else {
    const figmaApp = deps.findFigmaApp();
    if (figmaApp) {
      deps.log(`[OK] Figma Desktop found: ${figmaApp}`);
    } else {
      deps.log('[WARN] Figma Desktop was not found in /Applications or ~/Applications.');
      const hasBrew = await deps.isBrewAvailable();
      if (hasBrew) {
        const shouldInstall = options.yes
          ? true
          : deps.isInteractiveTty
            ? await deps.confirm('Install Figma Desktop via Homebrew ("brew install --cask figma")?', false)
            : false;

        if (shouldInstall) {
          deps.log('Running: brew install --cask figma');
          const installed = await deps.installFigmaWithBrew();
          if (installed) {
            deps.log('[OK] Figma Desktop installed via Homebrew.');
          } else {
            deps.error('[WARN] "brew install --cask figma" did not succeed. You can install Figma manually from https://www.figma.com/downloads/.');
          }
        } else {
          deps.log('     To install later: brew install --cask figma');
        }
      } else {
        deps.log('     Download Figma Desktop from https://www.figma.com/downloads/');
      }
    }
  }

  // 4. Report plugin bundle status and help import manifest.json
  deps.log(`[OK] Figma plugin bundle ready: ${plugin.manifestPath}`);

  const expectedDomain = `ws://localhost:${targetPort}`;
  if (!plugin.devAllowedDomains.includes(expectedDomain)) {
    deps.log(
      `[WARN] ${plugin.manifestPath} devAllowedDomains does not include "${expectedDomain}". Update manifest.json if using port ${targetPort}.`,
    );
  }

  if (deps.platform === 'darwin') {
    const shouldCopy = options.yes
      ? true
      : deps.isInteractiveTty
        ? await deps.confirm('Copy manifest.json path to clipboard (pbcopy)?', true)
        : false;

    if (shouldCopy) {
      const copied = await deps.copyToClipboard(plugin.manifestPath);
      if (copied) {
        deps.log('[OK] Copied manifest.json path to clipboard.');
      }
    }

    const shouldReveal = options.yes
      ? false
      : deps.isInteractiveTty
        ? await deps.confirm('Reveal manifest.json in Finder?', false)
        : false;

    if (shouldReveal) {
      await deps.revealInFinder(plugin.manifestPath);
    }
  }

  deps.log('');
  deps.log('Next steps:');
  deps.log('  1. Open Figma Desktop on a file where you have "Can edit" access.');
  deps.log('  2. Go to Plugins -> Development -> Import plugin from manifest...');
  deps.log(`  3. Select: ${plugin.manifestPath}`);
  deps.log('  4. Run Plugins -> Development -> Figma Local Bridge -> Open Bridge UI.');
  deps.log('  5. Run "figma-bridge doctor" to verify everything, then start "gemini" and run "/mcp".');

  return 0;
}
