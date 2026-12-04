import { chmod, copyFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const distDir = resolve(pkgRoot, 'dist');
const assetsPluginDir = resolve(pkgRoot, 'assets', 'figma-plugin');
const sourcePluginDir = resolve(repoRoot, 'packages', 'figma-plugin');

async function copyPluginAssets() {
  const requiredFiles = [
    ['manifest.json', 'manifest.json'],
    ['dist/code.js', 'dist/code.js'],
    ['dist/ui.html', 'dist/ui.html'],
  ];

  for (const [srcRel] of requiredFiles) {
    const srcPath = resolve(sourcePluginDir, srcRel);
    if (!existsSync(srcPath)) {
      throw new Error(
        `Missing built Figma plugin asset at ${srcPath}. Run "npm run build -w @figma-bridge/figma-plugin" first.`,
      );
    }
  }

  await rm(assetsPluginDir, { recursive: true, force: true });
  await mkdir(resolve(assetsPluginDir, 'dist'), { recursive: true });

  for (const [srcRel, destRel] of requiredFiles) {
    await copyFile(resolve(sourcePluginDir, srcRel), resolve(assetsPluginDir, destRel));
  }
}

async function build() {
  await mkdir(distDir, { recursive: true });

  const outfile = resolve(distDir, 'index.js');

  await esbuild.build({
    entryPoints: [resolve(pkgRoot, 'src', 'index.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    external: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'ws', 'zod'],
    logLevel: 'info',
  });

  await chmod(outfile, 0o755);
  await copyPluginAssets();
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
