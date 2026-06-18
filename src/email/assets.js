import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets');

/** @typedef {{filename:string, path:string, cid:string}} EmailAttachment */

/**
 * Returns nodemailer attachments for embedded email images (CID references).
 * The only embedded image is the circular bear medallion (cid:bear), shown as
 * the email's hero. It carries transparent corners so it reads cleanly on both
 * the light (parchment) and dark (teal) card, mirroring the web sign-in mark.
 * @returns {EmailAttachment[]}
 */
export function getEmailAttachments() {
  const specs = [{ file: 'bear.png', cid: 'bear' }];
  const out = [];
  for (const { file, cid } of specs) {
    const full = path.join(ASSETS_DIR, file);
    if (fs.existsSync(full)) {
      out.push({ filename: file, path: full, cid });
    }
  }
  return out;
}

/** True when the bear hero image is present. */
export function emailAssetsAvailable() {
  return getEmailAttachments().length >= 1;
}
