// Compares photos by their shape rather than their exact bytes, so a copy that's
// resized, recompressed, recoloured or mirrored still matches. Each photo becomes a
// 64-bit "difference hash" (made with ffmpeg); two photos match when few bits differ.
import { spawn } from 'node:child_process';

function run(args, input, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-800); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim().split('\n').at(-1) || 'ffmpeg couldn\'t read that picture.')); });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

let ok;
export async function canComparePhotos() {
  if (ok !== undefined) return ok;
  try { await run(['-hide_banner', '-version'], Buffer.alloc(0), 10000); ok = true; } catch { ok = false; }
  return ok;
}

/** 72 grey pixels (9 by 8) of a picture, optionally mirrored. */
async function tiny(data, mirror) {
  const vf = `${mirror ? 'hflip,' : ''}scale=9:8:flags=area,format=gray`;
  const px = await run(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', vf, '-f', 'rawvideo', 'pipe:1'], data);
  if (px.length < 72) throw new Error('ffmpeg couldn\'t read that picture.');
  return px;
}

/** The difference hash of 72 grey pixels, as 16 hex digits. */
export function dhash(px) {
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0';
  return BigInt(`0b${bits}`).toString(16).padStart(16, '0');
}

/** Hashes for a picture: as it is and mirrored. */
export async function hashPhoto(data) {
  return { hash: dhash(await tiny(data, false)), mirrored: dhash(await tiny(data, true)) };
}

/** How many of the 64 bits differ. */
export function distance(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

/** Similarity from 0 to 1 between a found picture's hash and a product photo's hashes. */
export function similarity(found, photo) {
  return 1 - Math.min(distance(found, photo.hash), distance(found, photo.mirrored)) / 64;
}

/** A photo counts as a copy at this similarity or above. */
export const MATCH = 0.86;
