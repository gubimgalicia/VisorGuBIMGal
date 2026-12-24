// Zero-dependency Ed25519 keygen, manifest signing, and verification for the desktop updater (E6).
// Uses Node.js built-in `node:crypto` Ed25519 (RFC 8032), matching `desktop/src/ed25519.rs`.
//
// Commands:
//   node scripts/updater-sign.mjs keygen
//   node scripts/updater-sign.mjs manifest --channel <stable|beta> --version <ver> --tag <tag> \
//     --file <setup.exe> --url <download_url> [--notes <text>] [--notes-file <path>] --out <latest.json>
//   node scripts/updater-sign.mjs verify --manifest <latest.json> --pubkey <base64> [--file <setup.exe>]
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ASN.1 DER prefixes for raw 32-byte Ed25519 keys (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function canonicalPayload(manifest) {
  return [
    'VisorGuBIMGal-update-v1',
    `channel=${manifest.channel}`,
    `version=${manifest.version}`,
    `tag=${manifest.tag}`,
    `url=${manifest.url}`,
    `sha256=${manifest.sha256.toLowerCase()}`,
    `size=${manifest.size}`,
    ''
  ].join('\n');
}

export function generateEd25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  const rawPub = spki.subarray(spki.length - 32);
  const rawSeed = pkcs8.subarray(pkcs8.length - 32);
  return {
    publicKeyBase64: rawPub.toString('base64'),
    privateKeyBase64: rawSeed.toString('base64')
  };
}

function loadPrivateKey(rawInput) {
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('-----BEGIN')) {
    return createPrivateKey(trimmed);
  }
  const buf = Buffer.from(trimmed, 'base64');
  if (buf.length === 32) {
    return createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, buf]),
      format: 'der',
      type: 'pkcs8'
    });
  }
  return createPrivateKey({ key: buf, format: 'der', type: 'pkcs8' });
}

function loadPublicKey(rawBase64) {
  const buf = Buffer.from(rawBase64.trim(), 'base64');
  if (buf.length !== 32) {
    throw new Error(`Expected 32-byte raw Ed25519 public key (got ${buf.length} bytes)`);
  }
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, buf]),
    format: 'der',
    type: 'spki'
  });
}

export function signManifestFields(fields, privateKeyRaw) {
  const key = loadPrivateKey(privateKeyRaw);
  const payload = Buffer.from(canonicalPayload(fields), 'utf8');
  const sig = sign(null, payload, key);
  const pubSpki = createPublicKey(key).export({ type: 'spki', format: 'der' });
  const pubBase64 = pubSpki.subarray(pubSpki.length - 32).toString('base64');
  return {
    manifest: { ...fields, signature: sig.toString('base64') },
    publicKeyBase64: pubBase64
  };
}

export function verifyManifestObject(manifest, publicKeyBase64) {
  const pub = loadPublicKey(publicKeyBase64);
  const sig = Buffer.from(manifest.signature, 'base64');
  if (sig.length !== 64) return false;
  const payload = Buffer.from(canonicalPayload(manifest), 'utf8');
  return verify(null, payload, pub, sig);
}

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      out[key] = 'true';
    } else {
      out[key] = val;
      i++;
    }
  }
  return out;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'keygen') {
    const pair = generateEd25519Keypair();
    console.log('Ed25519 updater keypair generated:\n');
    console.log('PUBLIC KEY (safe to commit in desktop/src/updater.rs or GitHub Repo Variable):');
    console.log(`  ${pair.publicKeyBase64}\n`);
    console.log('PRIVATE KEY (keep secret! Store ONLY in GitHub Actions Secret UPDATER_SIGNING_KEY):');
    console.log(`  ${pair.privateKeyBase64}`);
    return;
  }

  if (cmd === 'manifest') {
    const f = parseFlags(rest);
    const channel = f.channel;
    if (channel !== 'stable' && channel !== 'beta') {
      throw new Error('--channel must be "stable" or "beta"');
    }
    const version = (f.version ?? '').trim().replace(/^v/, '');
    const tag = (f.tag ?? `v${version}`).trim();
    const file = f.file;
    const url = f.url;
    const out = f.out;
    if (!version || !file || !url || !out) {
      throw new Error('Required flags: --channel --version --file --url --out');
    }
    const privateKeyRaw = process.env.UPDATER_SIGNING_KEY ?? '';
    if (!privateKeyRaw.trim()) {
      throw new Error('UPDATER_SIGNING_KEY environment variable is required to sign the manifest');
    }
    const bytes = readFileSync(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const size = statSync(file).size;
    const notes = f['notes-file'] ? readFileSync(f['notes-file'], 'utf8').trim() : (f.notes ?? '').trim();

    const { manifest, publicKeyBase64 } = signManifestFields(
      {
        schema: 1,
        channel,
        version,
        tag,
        pubDate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        notes,
        url,
        sha256,
        size
      },
      privateKeyRaw
    );
    if (!verifyManifestObject(manifest, publicKeyBase64)) {
      throw new Error('Self-verification of signed manifest failed');
    }
    writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`Signed ${out} for ${channel} v${version} (sha256=${sha256}, size=${size}, pubkey=${publicKeyBase64})`);
    return;
  }

  if (cmd === 'verify') {
    const f = parseFlags(rest);
    if (!f.manifest || !f.pubkey) {
      throw new Error('Required flags: --manifest --pubkey [--file]');
    }
    const manifest = JSON.parse(readFileSync(f.manifest, 'utf8'));
    if (!verifyManifestObject(manifest, f.pubkey)) {
      throw new Error('Ed25519 signature verification FAILED');
    }
    if (f.file) {
      const bytes = readFileSync(f.file);
      const gotSha = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== manifest.size) {
        throw new Error(`File size mismatch: got ${bytes.length}, manifest says ${manifest.size}`);
      }
      if (gotSha !== manifest.sha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch: got ${gotSha}, manifest says ${manifest.sha256}`);
      }
    }
    console.log(`OK: verified ${manifest.channel} v${manifest.version} (${manifest.tag})`);
    return;
  }

  console.error('Usage: node scripts/updater-sign.mjs <keygen|manifest|verify> [flags]');
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
