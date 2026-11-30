import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createManifest} from '../scripts/make-latest.mjs';

test('signed release manifest includes macOS archive URL and actual signature',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tauri-updater-test-'));
  try {
    const archive=path.join(dir,'Chat Session Orchestrator.app.tar.gz');
    const sig=archive+'.sig';
    fs.writeFileSync(archive,'archive');
    fs.writeFileSync(sig,'untrusted comment: signature from tauri secret key\nAA==\ntrusted comment: timestamp:123 file:app\nAA==\n');
    const m=createManifest(archive,sig,'hushmind3/chat-session-orchestrator','0.3.4');
    assert.equal(m.version,'0.3.4');
    assert.match(m.platforms['darwin-aarch64'].url,/releases\/download\/v0\.3\.4\/Chat\.Session\.Orchestrator\.app\.tar\.gz$/);
    assert.ok(m.platforms['darwin-aarch64'].signature.includes('trusted comment:'));
    fs.writeFileSync(sig,Buffer.from(fs.readFileSync(sig,'utf8')).toString('base64'));
    const encoded=createManifest(archive,sig,'hushmind3/chat-session-orchestrator','0.3.4');
    assert.equal(encoded.platforms['darwin-aarch64'].signature,fs.readFileSync(sig,'utf8'));
  } finally { fs.rmSync(dir,{force:true,recursive:true}); }
});
test('unsigned or invalid version must not publish updater manifest',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tauri-updater-test-'));
  try {
    const arc=path.join(dir,'test.app.tar.gz');fs.writeFileSync(arc,'archive');
    assert.throws(()=>createManifest(arc,arc+'.sig','hushmind3/chat-session-orchestrator','0.3.3'),/Missing updater/);
    assert.throws(()=>createManifest(arc,arc+'.sig','hushmind3/chat-session-orchestrator','version-latest'),/Semantic version/);
  } finally {fs.rmSync(dir,{force:true,recursive:true});}
});
