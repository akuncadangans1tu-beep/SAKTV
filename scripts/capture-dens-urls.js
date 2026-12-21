import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureDensEntriesFromHar, mergeDensCandidates } from '../src/dens-capture.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FILE = path.join(PROJECT_ROOT, 'sources/dens-tv.m3u');
const MAX_HAR_BYTES = 64 * 1024 * 1024;
const USAGE = `Pemroses tangkapan HAR Dens.TV

Pemakaian:
  npm run capture:dens -- <capture.har>
  npm run capture:dens -- --har <capture.har>

Tool ini membaca HAR lokal, mengambil hanya permintaan GET HTTPS ke manifest .m3u8 di host *.dens.tv,
menyalin Referer dan User-Agent yang terekam, lalu menggabungkannya ke ${path.relative(PROJECT_ROOT, SOURCE_FILE)}.
Cookie dan Authorization tidak disalin. File HAR tidak diunggah atau diubah.
`;

function parseArgs(args) {
  let harPath = '';
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--help' || argument === '-h') return { help: true };
    if (argument === '--har') {
      harPath = args[index + 1] || '';
      index += 1;
      continue;
    }
    if (argument.startsWith('-')) throw new Error(`Opsi tidak dikenal: ${argument}`);
    if (harPath) throw new Error('Hanya satu file HAR yang dapat diproses sekaligus.');
    harPath = argument;
  }
  return { harPath, help: false };
}

async function atomicWrite(filePath, contents) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, contents, 'utf8');
  await rename(temporaryPath, filePath);
}

try {
  const { harPath, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
  } else if (!harPath) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    const resolvedHarPath = path.resolve(process.cwd(), harPath);
    const fileInfo = await stat(resolvedHarPath);
    if (!fileInfo.isFile()) throw new Error('Path tangkapan HAR bukan file.');
    if (fileInfo.size > MAX_HAR_BYTES) throw new Error('File HAR terlalu besar (batas 64 MiB).');

    const harText = await readFile(resolvedHarPath, 'utf8');
    const captured = captureDensEntriesFromHar(harText);
    if (captured.entries.length === 0) {
      const { manifestRequests, skippedMissingHeaders, skippedInvalidHeaders, skippedSensitiveUrl } = captured.stats;
      console.error(
        `Tidak ada kandidat HLS yang dapat diimpor dari ${manifestRequests} permintaan manifest Dens.TV. `
        + `${skippedMissingHeaders} tanpa Referer/User-Agent lengkap, ${skippedInvalidHeaders} dengan header yang tidak valid, `
        + `${skippedSensitiveUrl} URL dengan parameter sensitif dilewati. Sumber tidak diubah.`,
      );
      process.exitCode = 1;
    } else {
      const existing = await readFile(SOURCE_FILE, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '#EXTM3U\n';
        throw error;
      });
      const merged = mergeDensCandidates(existing, captured.entries);
      await atomicWrite(SOURCE_FILE, merged.text);
      console.log(
        `Tangkapan selesai: ${captured.stats.captured} manifest HLS diproses; `
        + `${merged.added} kandidat baru, ${merged.updated} header diperbarui, ${merged.total} kandidat di sumber gabungan.`,
      );
      if (captured.stats.skippedMissingHeaders || captured.stats.skippedInvalidHeaders || captured.stats.skippedSensitiveUrl) {
        console.log(
          `Dilewati: ${captured.stats.skippedMissingHeaders} tanpa header wajib, `
          + `${captured.stats.skippedInvalidHeaders} header tidak valid, `
          + `${captured.stats.skippedSensitiveUrl} URL berparameter sensitif.`,
        );
      }
      console.log('Tinjau URL/query yang ditambahkan, lalu jalankan npm run update agar semua kandidat melewati pemeriksaan availability.');
    }
  }
} catch (error) {
  console.error(`Tangkapan Dens.TV gagal: ${error.message}`);
  process.exitCode = 1;
}
