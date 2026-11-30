import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Usage: node scripts/make-latest.mjs <archive> <archive.sig> <owner/repo> <version>
export function createManifest(archive, signatureFile, repo, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Semantic version required');
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) throw Error('Invalid repository');
  if (!archive.endsWith('.app.tar.gz')) throw Error('Expected signed macOS .app.tar.gz updater archive');
  if (!fs.existsSync(archive) || !fs.existsSync(signatureFile)) throw Error('Missing updater artifact/signature');
  const signature = fs.readFileSync(signatureFile, 'utf8').trim();
  // Tauri writes minisign's text payload as Base64 in .sig; keep that exact
  // value for the updater manifest while validating the decoded structure.
  const decoded = Buffer.from(signature, 'base64').toString('utf8');
  const payload = decoded.includes('trusted comment:') ? decoded : signature;
  if (!payload.includes('trusted comment:') || !payload.includes('untrusted comment:')) {
    throw Error('Invalid minisign signature');
  }
  // gh release upload normalizes spaces in asset names to periods.
  const assetName = path.basename(archive).replaceAll(' ', '.');
  const url = `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(assetName)}`;
  return {
    version,
    notes: `Chat Session Orchestrator v${version}`,
    pub_date: new Date().toISOString(),
    platforms: { 'darwin-aarch64': { url, signature } }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [archive, signatureFile, repo, version] = process.argv.slice(2);
  fs.writeFileSync('latest.json', JSON.stringify(createManifest(archive,signatureFile,repo,version),null,2)+'\n');
}
