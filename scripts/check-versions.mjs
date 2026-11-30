import fs from 'node:fs';
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
const tauri=JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json','utf8'));
const cargo=fs.readFileSync('src-tauri/Cargo.toml','utf8');
const rustVersion=cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (pkg.version !== tauri.version || pkg.version !== rustVersion) {
  throw Error('Version mismatch: package='+pkg.version+', tauri='+tauri.version+', cargo='+rustVersion);
}
console.log('Version consistency OK: '+pkg.version);
