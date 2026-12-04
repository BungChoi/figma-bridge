import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliParseError, parseCliArgs } from '../src/cli.js';
import { runDoctor } from '../src/doctor.js';
import {
  buildMcpServerEntry,
  inspectGeminiSettings,
  mergeGeminiSettings,
  SettingsError,
  upsertGeminiSettingsFile,
} from '../src/settings.js';
import { runSetup } from '../src/setup.js';

describe('CLI argument parser', () => {
  it('defaults to stdio mode and supports --stdio, --help, --version', () => {
    assert.deepEqual(parseCliArgs([]), { command: 'stdio' });
    assert.deepEqual(parseCliArgs(['--stdio']), { command: 'stdio' });
    assert.deepEqual(parseCliArgs(['-h']), { command: 'help' });
    assert.deepEqual(parseCliArgs(['--help']), { command: 'help' });
    assert.deepEqual(parseCliArgs(['--version']), { command: 'version' });
    assert.deepEqual(parseCliArgs(['-v']), { command: 'version' });
  });

  it('parses setup and doctor flags', () => {
    assert.deepEqual(
      parseCliArgs([
        'setup',
        '--yes',
        '--skip-figma-check',
        '--port',
        '39000',
        '--settings=/tmp/custom.json',
      ]),
      {
        command: 'setup',
        yes: true,
        skipFigmaCheck: true,
        port: 39000,
        settingsPath: '/tmp/custom.json',
      },
    );

    assert.deepEqual(
      parseCliArgs(['doctor', '--json', '--port=38452', '--settings', '/tmp/s.json']),
      {
        command: 'doctor',
        port: 38452,
        settingsPath: '/tmp/s.json',
        json: true,
      },
    );
  });

  it('throws CliParseError for unknown commands or invalid ports', () => {
    assert.throws(() => parseCliArgs(['unknown']), CliParseError);
    assert.throws(() => parseCliArgs(['setup', '--port', '99999']), CliParseError);
    assert.throws(() => parseCliArgs(['setup', '--port', 'abc']), CliParseError);
    assert.throws(() => parseCliArgs(['doctor', '--bogus']), CliParseError);
  });

  it('rejects trailing arguments after --help and --version while keeping subcommand --help', () => {
    assert.throws(() => parseCliArgs(['--version', '--extra']), CliParseError);
    assert.throws(() => parseCliArgs(['--help', '--extra']), CliParseError);
    assert.deepEqual(parseCliArgs(['setup', '--help']), { command: 'help' });
    assert.deepEqual(parseCliArgs(['doctor', '--help']), { command: 'help' });
  });
});

describe('Gemini settings management', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('creates settings.json when absent and omits env for default port', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-test-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, '.gemini', 'settings.json');

    const result = await upsertGeminiSettingsFile(
      settingsPath,
      buildMcpServerEntry('/app/dist/index.js'),
    );

    assert.equal(result.created, true);
    assert.equal(result.backupPath, null);
    assert.equal(result.replacedExistingEntry, false);

    const inspected = await inspectGeminiSettings(settingsPath);
    assert.equal(inspected.exists, true);
    assert.equal(inspected.validJson, true);
    assert.equal(inspected.validShape, true);
    assert.deepEqual(inspected.entry, {
      command: 'node',
      args: ['/app/dist/index.js'],
      env: undefined,
    });
  });

  it('merges into existing settings.json, preserves other servers, and creates backup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-test-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'settings.json');
    const original = JSON.stringify(
      {
        theme: 'dark',
        mcpServers: {
          maestro: { command: 'maestro', args: ['mcp'] },
        },
      },
      null,
      2,
    );
    await writeFile(settingsPath, original, 'utf8');

    const result = await upsertGeminiSettingsFile(
      settingsPath,
      buildMcpServerEntry('/app/dist/index.js', 39001),
    );

    assert.equal(result.created, false);
    assert.equal(result.backupPath, `${settingsPath}.bak`);
    assert.equal(await readFile(`${settingsPath}.bak`, 'utf8'), original);

    const parsed = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      theme: string;
      mcpServers: Record<string, unknown>;
    };
    assert.equal(parsed.theme, 'dark');
    assert.deepEqual(parsed.mcpServers.maestro, { command: 'maestro', args: ['mcp'] });
    assert.deepEqual(parsed.mcpServers['figma-bridge'], {
      command: 'node',
      args: ['/app/dist/index.js'],
      env: { FIGMA_BRIDGE_PORT: '39001' },
    });
  });

  it('refuses to overwrite invalid JSON or non-object mcpServers', () => {
    assert.throws(
      () => mergeGeminiSettings('{ invalid json', buildMcpServerEntry('/app/dist/index.js')),
      (err: unknown) => err instanceof SettingsError && err.code === 'INVALID_SETTINGS_JSON',
    );
    assert.throws(
      () => mergeGeminiSettings('{"mcpServers": []}', buildMcpServerEntry('/app/dist/index.js')),
      (err: unknown) => err instanceof SettingsError && err.code === 'INVALID_SETTINGS_SHAPE',
    );
  });
});

describe('runSetup & runDoctor', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('completes setup successfully and copies manifest path when requested', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-setup-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'settings.json');
    const entrypointPath = join(dir, 'index.js');
    await writeFile(entrypointPath, '// stub', 'utf8');

    const copiedTexts: string[] = [];
    const logs: string[] = [];

    const code = await runSetup(
      { yes: true, skipFigmaCheck: false, settingsPath },
      {
        platform: 'darwin',
        isInteractiveTty: false,
        entrypointPath,
        settingsPath,
        findFigmaApp: () => '/Applications/Figma.app',
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: '/repo/packages/figma-plugin/manifest.json',
          codePath: '/repo/packages/figma-plugin/dist/code.js',
          uiPath: '/repo/packages/figma-plugin/dist/ui.html',
          missingFiles: [],
          devAllowedDomains: ['ws://localhost:38451'],
        }),
        copyToClipboard: async (text) => {
          copiedTexts.push(text);
          return true;
        },
        revealInFinder: async () => false,
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      },
    );

    assert.equal(code, 0);
    assert.deepEqual(copiedTexts, ['/repo/packages/figma-plugin/manifest.json']);
    const inspected = await inspectGeminiSettings(settingsPath);
    assert.equal(inspected.entry?.args?.[0], entrypointPath);
  });

  it('offers brew install --cask figma when Figma.app is missing and --yes is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-setup-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'settings.json');
    let brewInstallCalled = false;

    const code = await runSetup(
      { yes: true, skipFigmaCheck: false, settingsPath },
      {
        platform: 'darwin',
        isInteractiveTty: false,
        entrypointPath: '/app/dist/index.js',
        settingsPath,
        fileExists: () => true,
        findFigmaApp: () => null,
        isBrewAvailable: async () => true,
        installFigmaWithBrew: async () => {
          brewInstallCalled = true;
          return true;
        },
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: '/repo/packages/figma-plugin/manifest.json',
          codePath: '/repo/packages/figma-plugin/dist/code.js',
          uiPath: '/repo/packages/figma-plugin/dist/ui.html',
          missingFiles: [],
          devAllowedDomains: ['ws://localhost:38451'],
        }),
        copyToClipboard: async () => true,
        log: () => {},
        error: () => {},
      },
    );

    assert.equal(code, 0);
    assert.equal(brewInstallCalled, true);
  });

  it('returns exit code 1 when settings.json is invalid JSON or plugin assets are missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-setup-'));
    tempDirs.push(dir);
    const badSettingsPath = join(dir, 'bad.json');
    await writeFile(badSettingsPath, '{broken', 'utf8');

    const badJsonCode = await runSetup(
      { yes: true, skipFigmaCheck: true, settingsPath: badSettingsPath },
      { log: () => {}, error: () => {} },
    );
    assert.equal(badJsonCode, 1);

    const validSettingsPath = join(dir, 'good.json');
    const missingPluginCode = await runSetup(
      { yes: true, skipFigmaCheck: true, settingsPath: validSettingsPath },
      {
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: null,
          codePath: null,
          uiPath: null,
          missingFiles: ['dist/code.js', 'dist/ui.html'],
          devAllowedDomains: [],
        }),
        log: () => {},
        error: () => {},
      },
    );
    assert.equal(missingPluginCode, 1);
    assert.equal(existsSync(validSettingsPath), false);

    const existingSettingsPath = join(dir, 'existing.json');
    const originalContent = '{"theme":"dark"}\n';
    await writeFile(existingSettingsPath, originalContent, 'utf8');
    const missingPluginExistingCode = await runSetup(
      { yes: true, skipFigmaCheck: true, settingsPath: existingSettingsPath },
      {
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: null,
          codePath: null,
          uiPath: null,
          missingFiles: ['dist/code.js', 'dist/ui.html'],
          devAllowedDomains: [],
        }),
        log: () => {},
        error: () => {},
      },
    );
    assert.equal(missingPluginExistingCode, 1);
    assert.equal(await readFile(existingSettingsPath, 'utf8'), originalContent);
  });

  it('reports pass, warn (EADDRINUSE), and fail states accurately in runDoctor', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-doctor-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'settings.json');
    const entrypointPath = join(dir, 'index.js');
    await writeFile(entrypointPath, '// stub', 'utf8');
    await upsertGeminiSettingsFile(settingsPath, buildMcpServerEntry(entrypointPath));

    const outputLines: string[] = [];
    const okCode = await runDoctor(
      { json: true, settingsPath },
      {
        nodeVersion: '22.22.2',
        platform: 'darwin',
        settingsPath,
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: '/repo/packages/figma-plugin/manifest.json',
          codePath: '/repo/packages/figma-plugin/dist/code.js',
          uiPath: '/repo/packages/figma-plugin/dist/ui.html',
          missingFiles: [],
          devAllowedDomains: ['ws://localhost:38451'],
        }),
        findFigmaApp: () => '/Applications/Figma.app',
        probePort: async () => ({ available: false, code: 'EADDRINUSE', message: 'in use' }),
        log: (line) => outputLines.push(line),
      },
    );

    assert.equal(okCode, 0);
    const report = JSON.parse(outputLines.join('\n')) as {
      ok: boolean;
      checks: Array<{ id: string; status: string }>;
    };
    assert.equal(report.ok, true);
    assert.equal(report.checks.find((c) => c.id === 'bridge-port')?.status, 'warn');

    const failCode = await runDoctor(
      { json: false, settingsPath },
      {
        nodeVersion: '18.19.0',
        platform: 'linux',
        settingsPath,
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: '/repo/packages/figma-plugin/manifest.json',
          codePath: '/repo/packages/figma-plugin/dist/code.js',
          uiPath: '/repo/packages/figma-plugin/dist/ui.html',
          missingFiles: [],
          devAllowedDomains: ['ws://localhost:38451'],
        }),
        probePort: async () => ({ available: true }),
        log: () => {},
      },
    );
    assert.equal(failCode, 1);
  });

  it('fails gemini-settings check in runDoctor when mcpServers["figma-bridge"] has no command', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'figma-bridge-doctor-empty-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ mcpServers: { 'figma-bridge': {} } }), 'utf8');

    const outputLines: string[] = [];
    const code = await runDoctor(
      { json: true, settingsPath },
      {
        nodeVersion: '22.22.2',
        platform: 'linux',
        settingsPath,
        inspectPlugin: async () => ({
          pluginDir: '/repo/packages/figma-plugin',
          manifestPath: '/repo/packages/figma-plugin/manifest.json',
          codePath: '/repo/packages/figma-plugin/dist/code.js',
          uiPath: '/repo/packages/figma-plugin/dist/ui.html',
          missingFiles: [],
          devAllowedDomains: ['ws://localhost:38451'],
        }),
        probePort: async () => ({ available: true }),
        log: (line) => outputLines.push(line),
      },
    );

    assert.equal(code, 1);
    const report = JSON.parse(outputLines.join('\n')) as {
      ok: boolean;
      checks: Array<{ id: string; status: string }>;
    };
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.id === 'gemini-settings')?.status, 'fail');
  });
});
