import fs from 'node:fs';
import path from 'node:path';
import selfsigned from 'selfsigned';
import { logger } from './logger.js';

const SELF_SIGNED_CERT = 'carebeary.crt';
const SELF_SIGNED_KEY = 'carebeary.key';

async function generateSelfSigned(certsDir) {
  fs.mkdirSync(certsDir, { recursive: true });
  const attrs = [{ name: 'commonName', value: 'localhost' }];
  // selfsigned v5's generate() is async (returns a Promise).
  const pems = await selfsigned.generate(attrs, {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          { type: 7, ip: '::1' },
        ],
      },
    ],
  });
  const certPath = path.join(certsDir, SELF_SIGNED_CERT);
  const keyPath = path.join(certsDir, SELF_SIGNED_KEY);
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(keyPath, pems.private, { mode: 0o600 });
  return { cert: pems.cert, key: pems.private, certPath, keyPath };
}

/**
 * Returns { key, cert } for the HTTPS server.
 *  - If conf.json provides tls.certPath and tls.keyPath, those files are used.
 *  - Otherwise a self-signed certificate is generated (once) into certs/ and reused.
 */
export async function getTlsOptions(config) {
  const { certPath, keyPath } = config.tls;

  if (certPath && keyPath) {
    if (!fs.existsSync(certPath)) throw new Error(`tls.certPath not found: ${certPath}`);
    if (!fs.existsSync(keyPath)) throw new Error(`tls.keyPath not found: ${keyPath}`);
    logger.info(`[tls] using configured certificate ${certPath}`);
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  }

  const generatedCert = path.join(config.certsDir, SELF_SIGNED_CERT);
  const generatedKey = path.join(config.certsDir, SELF_SIGNED_KEY);
  if (fs.existsSync(generatedCert) && fs.existsSync(generatedKey)) {
    logger.info(`[tls] using existing self-signed certificate ${generatedCert}`);
    return { cert: fs.readFileSync(generatedCert), key: fs.readFileSync(generatedKey) };
  }

  logger.warn('[tls] no certificate configured; generating a self-signed certificate in certs/.');
  logger.warn('[tls] browsers will warn about it; that is expected for local/self-hosted use.');
  const pems = await generateSelfSigned(config.certsDir);
  logger.info('[tls] self-signed certificate generated');
  return { cert: pems.cert, key: pems.key };
}

// Allow `npm run gen-cert` to (re)generate a self-signed certificate on demand.
if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--generate')) {
  const { ROOT_DIR } = await import('./config.js');
  const certsDir = path.join(ROOT_DIR, 'certs');
  const pems = await generateSelfSigned(certsDir);
  console.log(`Generated self-signed certificate:\n  ${pems.certPath}\n  ${pems.keyPath}`);
}
