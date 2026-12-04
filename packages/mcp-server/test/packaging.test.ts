import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectPluginAssets, resolvePluginDirectory } from '../src/paths.js';

describe('Packaging & Plugin Asset Resolution', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('resolves assets/figma-plugin when running outside the monorepo', async () => {
    const pkgRoot = await mkdtemp(join(tmpdir(), 'figma-bridge-pkg-'));
    tempDirs.push(pkgRoot);

    const distEntryUrl = pathToFileURL(join(pkgRoot, 'dist', 'index.js')).href;
    const assetsPluginDir = join(pkgRoot, 'assets', 'figma-plugin');
    await mkdir(join(assetsPluginDir, 'dist'), { recursive: true });
    await writeFile(
      join(assetsPluginDir, 'manifest.json'),
      JSON.stringify({
        name: 'Figma Local Bridge',
        networkAccess: { devAllowedDomains: ['ws://localhost:38451'] },
      }),
      'utf8',
    );
    await writeFile(join(assetsPluginDir, 'dist', 'code.js'), '// code', 'utf8');
    await writeFile(join(assetsPluginDir, 'dist', 'ui.html'), '<html></html>', 'utf8');

    const resolvedDir = resolvePluginDirectory(distEntryUrl);
    assert.equal(resolvedDir, assetsPluginDir);

    const assets = await inspectPluginAssets(undefined, distEntryUrl);
    assert.deepEqual(assets.missingFiles, []);
    assert.deepEqual(assets.devAllowedDomains, ['ws://localhost:38451']);
  });

  it('prefers workspace packages/figma-plugin over assets/figma-plugin inside the monorepo', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'figma-bridge-mono-'));
    tempDirs.push(workspaceRoot);

    const pkgRoot = join(workspaceRoot, 'packages', 'mcp-server');
    const canonicalPlugin = join(workspaceRoot, 'packages', 'figma-plugin');
    const copiedAssets = join(pkgRoot, 'assets', 'figma-plugin');

    await mkdir(join(pkgRoot, 'dist'), { recursive: true });
    await mkdir(canonicalPlugin, { recursive: true });
    await mkdir(copiedAssets, { recursive: true });
    await writeFile(join(canonicalPlugin, 'manifest.json'), '{}', 'utf8');
    await writeFile(join(copiedAssets, 'manifest.json'), '{}', 'utf8');

    const resolvedDir = resolvePluginDirectory(
      pathToFileURL(join(pkgRoot, 'dist', 'index.js')).href,
    );
    assert.equal(resolvedDir, canonicalPlugin);
  });

  it('ships bundled dist/index.js and assets/figma-plugin after build', () => {
    const pkgRoot = join(import.meta.dirname, '..');
    assert.equal(existsSync(join(pkgRoot, 'dist', 'index.js')), true);
    assert.equal(existsSync(join(pkgRoot, 'assets', 'figma-plugin', 'manifest.json')), true);
    assert.equal(existsSync(join(pkgRoot, 'assets', 'figma-plugin', 'dist', 'code.js')), true);
    assert.equal(existsSync(join(pkgRoot, 'assets', 'figma-plugin', 'dist', 'ui.html')), true);
  });
});
