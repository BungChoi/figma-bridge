import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PluginAssetsInfo {
  pluginDir: string | null;
  manifestPath: string | null;
  codePath: string | null;
  uiPath: string | null;
  missingFiles: string[];
  devAllowedDomains: string[];
}

export function resolvePackageRoot(fromUrl = import.meta.url): string {
  return resolve(dirname(fileURLToPath(fromUrl)), '..');
}

export function parseStrictPort(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return null;
  }
  return parsed;
}

export function readPackageVersion(fromUrl = import.meta.url): string {
  try {
    const raw = readFileSync(resolve(resolvePackageRoot(fromUrl), 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall back to default version string if package.json is unreadable
  }
  return '0.1.0';
}

export function resolveServerEntrypoint(fromUrl = import.meta.url): string {
  return resolve(resolvePackageRoot(fromUrl), 'dist', 'index.js');
}

export function resolveGeminiSettingsPath(homeDir = homedir()): string {
  return resolve(homeDir, '.gemini', 'settings.json');
}

export function findFigmaAppPath(
  homeDir = homedir(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'darwin') {
    return null;
  }

  const candidates = [
    '/Applications/Figma.app',
    resolve(homeDir, 'Applications', 'Figma.app'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function resolvePluginDirectory(fromUrl = import.meta.url): string | null {
  const pkgRoot = resolvePackageRoot(fromUrl);
  const candidates = [
    resolve(pkgRoot, 'figma-plugin'),
    resolve(pkgRoot, '..', 'figma-plugin'),
    resolve(pkgRoot, 'assets', 'figma-plugin'),
  ];

  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'manifest.json'))) {
      return candidate;
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export async function inspectPluginAssets(
  pluginDirOverride?: string | null,
  fromUrl = import.meta.url,
): Promise<PluginAssetsInfo> {
  const pluginDir =
    pluginDirOverride !== undefined ? pluginDirOverride : resolvePluginDirectory(fromUrl);

  if (!pluginDir) {
    return {
      pluginDir: null,
      manifestPath: null,
      codePath: null,
      uiPath: null,
      missingFiles: ['manifest.json', 'dist/code.js', 'dist/ui.html'],
      devAllowedDomains: [],
    };
  }

  const manifestPath = resolve(pluginDir, 'manifest.json');
  const codePath = resolve(pluginDir, 'dist', 'code.js');
  const uiPath = resolve(pluginDir, 'dist', 'ui.html');

  const requiredFiles: Array<[string, string]> = [
    ['manifest.json', manifestPath],
    ['dist/code.js', codePath],
    ['dist/ui.html', uiPath],
  ];

  const missingFiles = requiredFiles
    .filter(([, fullPath]) => !existsSync(fullPath))
    .map(([label]) => label);

  let devAllowedDomains: string[] = [];
  if (existsSync(manifestPath)) {
    try {
      const raw = await readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        networkAccess?: { devAllowedDomains?: unknown };
      };
      const domains = parsed?.networkAccess?.devAllowedDomains;
      if (Array.isArray(domains)) {
        devAllowedDomains = domains.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      // Leave devAllowedDomains empty if manifest.json cannot be parsed
    }
  }

  return {
    pluginDir,
    manifestPath,
    codePath,
    uiPath,
    missingFiles,
    devAllowedDomains,
  };
}
