import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const releaseDir = resolve(repoRoot, 'release');
const mcpPkgPath = resolve(repoRoot, 'packages', 'mcp-server', 'package.json');
const formulaTemplatePath = resolve(repoRoot, 'packaging', 'homebrew', 'figma-bridge.rb');
const requiredBuildArtifacts = [
  'packages/mcp-server/dist/index.js',
  'packages/mcp-server/assets/figma-plugin/manifest.json',
  'packages/mcp-server/assets/figma-plugin/dist/code.js',
  'packages/mcp-server/assets/figma-plugin/dist/ui.html',
];

async function assertBuildArtifactsExist() {
  const missing = [];
  for (const relPath of requiredBuildArtifacts) {
    try {
      await access(resolve(repoRoot, relPath));
    } catch {
      missing.push(relPath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing build artifact(s): ${missing.join(', ')}. Run "npm run build" first.`,
    );
  }
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

async function main() {
  const pkgRaw = await readFile(mcpPkgPath, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const version = String(pkg.version);
  const expectedTag = `v${version}`;

  if (process.env.GITHUB_REF_NAME?.startsWith('v') && process.env.GITHUB_REF_NAME !== expectedTag) {
    throw new Error(
      `Git tag "${process.env.GITHUB_REF_NAME}" does not match packages/mcp-server/package.json version "${expectedTag}".`,
    );
  }

  await assertBuildArtifactsExist();

  await rm(releaseDir, { recursive: true, force: true });
  await mkdir(releaseDir, { recursive: true });

  const packOutput = execFileSync(
    'npm',
    ['pack', '-w', pkg.name, '--pack-destination', releaseDir],
    { cwd: repoRoot, encoding: 'utf8' },
  ).trim();

  const tarballName = packOutput.split(/\r?\n/).filter(Boolean).pop();
  if (!tarballName) {
    throw new Error('Failed to determine tarball filename from npm pack output.');
  }

  const tarballPath = resolve(releaseDir, tarballName);
  const sha256 = await sha256File(tarballPath);
  const checksumLine = `${sha256}  ${tarballName}\n`;
  await writeFile(resolve(releaseDir, 'SHA256SUMS.txt'), checksumLine, 'utf8');

  const tag = `v${version}`;
  const tarballUrl = `https://github.com/BungChoi/figma-bridge/releases/download/${tag}/${tarballName}`;
  const formulaTemplate = await readFile(formulaTemplatePath, 'utf8');
  const renderedFormula = formulaTemplate
    .replaceAll('__TARBALL_URL__', tarballUrl)
    .replaceAll('__SHA256__', sha256)
    .replaceAll('__VERSION__', version);

  const renderedFormulaPath = resolve(releaseDir, 'figma-bridge.rb');
  await writeFile(renderedFormulaPath, renderedFormula, 'utf8');

  console.log(`Release tarball: ${tarballPath}`);
  console.log(`SHA-256:         ${sha256}`);
  console.log(`Homebrew file:   ${renderedFormulaPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
