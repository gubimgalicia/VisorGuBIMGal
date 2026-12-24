import assert from 'node:assert/strict';
import {
  canonicalPayload,
  generateEd25519Keypair,
  signManifestFields,
  verifyManifestObject
} from '../scripts/updater-sign.mjs';
import { DesktopUpdatePort } from '../src/infrastructure/updater/DesktopUpdatePort.ts';
import { WebUpdatePort } from '../src/infrastructure/updater/WebUpdatePort.ts';

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
  passed++;
}

await test('Ed25519 keygen, manifest signing, and tamper detection work end-to-end', () => {
  const { publicKeyBase64, privateKeyBase64 } = generateEd25519Keypair();
  assert.equal(Buffer.from(publicKeyBase64, 'base64').length, 32);
  assert.equal(Buffer.from(privateKeyBase64, 'base64').length, 32);

  const fields = {
    schema: 1,
    channel: 'beta',
    version: '0.1.2-beta.1',
    tag: 'v0.1.2-beta.1',
    pubDate: '2026-12-11T10:00:00Z',
    notes: 'Beta release notes',
    url: 'https://github.com/NickNunes26/VisorGuBIMGal/releases/download/v0.1.2-beta.1/VisorGuBIMGal_0.1.2-beta.1_x64-setup.exe',
    sha256: 'a'.repeat(64),
    size: 123456
  };
  const { manifest, publicKeyBase64: derivedPub } = signManifestFields(fields, privateKeyBase64);
  assert.equal(derivedPub, publicKeyBase64);
  assert.ok(canonicalPayload(manifest).startsWith('VisorGuBIMGal-update-v1\nchannel=beta\n'));
  assert.equal(verifyManifestObject(manifest, publicKeyBase64), true);

  // Tampering any signed field invalidates the Ed25519 signature.
  assert.equal(verifyManifestObject({ ...manifest, channel: 'stable' }, publicKeyBase64), false);
  assert.equal(verifyManifestObject({ ...manifest, version: '0.1.3-beta.1' }, publicKeyBase64), false);
  assert.equal(verifyManifestObject({ ...manifest, size: 123457 }, publicKeyBase64), false);
  assert.equal(verifyManifestObject({ ...manifest, sha256: 'b'.repeat(64) }, publicKeyBase64), false);

  // Different public key fails verification.
  const other = generateEd25519Keypair();
  assert.equal(verifyManifestObject(manifest, other.publicKeyBase64), false);
});

await test('WebUpdatePort is a safe unsupported no-op in browser builds', async () => {
  const port = new WebUpdatePort();
  assert.equal(port.supported, false);
  const st = await port.getState();
  assert.equal(st.supported, false);
  assert.equal(st.state, 'idle');
  const unsub = port.onStatus(() => {});
  unsub();
});

await test('DesktopUpdatePort uses disjoint IPC IDs and dispatches updater-status events', async () => {
  const sent = [];
  let listener = null;
  const fakeHost = {
    postMessage(msg) {
      sent.push(msg);
      if (msg.cmd === 'updaterGetState') {
        listener({
          data: {
            id: msg.id,
            ok: true,
            result: { supported: true, channel: 'stable', currentVersion: '0.1.0', state: 'idle' }
          }
        });
      } else if (msg.cmd === 'updaterSetChannel') {
        listener({
          data: {
            id: msg.id,
            ok: true,
            result: { supported: true, channel: msg.args.channel, currentVersion: '0.1.0', state: 'idle' }
          }
        });
      }
    },
    addEventListener(type, fn) {
      if (type === 'message') listener = fn;
    }
  };

  const port = new DesktopUpdatePort(fakeHost);
  const events = [];
  const unsub = port.onStatus((s) => events.push(s));

  const s0 = await port.getState();
  assert.equal(s0.channel, 'stable');
  assert.ok(sent[0].id >= 2_000_000_000, 'IDs must stay disjoint from file and kernel bridges');

  const s1 = await port.setChannel('beta');
  assert.equal(s1.channel, 'beta');

  listener({
    data: JSON.stringify({
      event: 'updater-status',
      status: { supported: true, channel: 'beta', currentVersion: '0.1.0', state: 'available' }
    })
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].state, 'available');
  unsub();
});

console.log(`\nt186-updater-test: ${passed}/${passed} pass`);
