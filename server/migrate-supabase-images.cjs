require('dotenv').config({ path: __dirname + '/.env' });

const { Pool } = require('pg');
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const db = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 10000
});

const uploadRoot = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const SUPABASE_HOST_SUFFIX = '.supabase.co';
const MAX_BYTES = 8 * 1024 * 1024;

function isSupabaseStorageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname.endsWith(SUPABASE_HOST_SUFFIX) &&
      /^\/storage\/v1\/object\/(public|sign)\//.test(url.pathname);
  } catch {
    return false;
  }
}

async function downloadImage(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('download_http_' + response.status);
  const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) {
    throw new Error('unsupported_content_type_' + (type || 'missing'));
  }
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_BYTES) throw new Error('image_too_large');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_BYTES) throw new Error('invalid_or_oversized_image');
  return { buffer, type };
}

async function saveLocalImage(buffer, type, prefix) {
  await fs.promises.mkdir(uploadRoot, { recursive: true });
  const id = crypto.randomBytes(5).toString('hex');
  if (type === 'image/gif') {
    const filename = prefix + '-' + id + '.gif';
    const destination = path.join(uploadRoot, filename);
    await fs.promises.writeFile(destination, buffer, { flag: 'wx' });
    return filename;
  }
  const metadata = await sharp(buffer).metadata();
  if (!['jpeg', 'png', 'webp'].includes(metadata.format)) throw new Error('invalid_image_format');
  const output = await sharp(buffer).rotate().webp({ quality: 82, effort: 4 }).toBuffer();
  const filename = prefix + '-' + id + '.webp';
  const destination = path.join(uploadRoot, filename);
  await fs.promises.writeFile(destination, output, { flag: 'wx' });
  return filename;
}

async function migrateColumn({ table, idColumn, urlColumn, pathColumn = null, prefix }) {
  const selected = pathColumn
    ? `SELECT ${idColumn} AS id, ${urlColumn} AS image_url, ${pathColumn} AS image_path FROM public.${table} WHERE ${urlColumn} LIKE '%supabase.co/storage/v1/object/%' ORDER BY ${idColumn}`
    : `SELECT ${idColumn} AS id, ${urlColumn} AS image_url FROM public.${table} WHERE ${urlColumn} LIKE '%supabase.co/storage/v1/object/%' ORDER BY ${idColumn}`;
  const { rows } = await db.query(selected);
  let migrated = 0;
  let skipped = 0;
  const failures = [];

  for (const row of rows) {
    if (!isSupabaseStorageUrl(row.image_url)) {
      skipped++;
      continue;
    }
    let filename = null;
    try {
      const { buffer, type } = await downloadImage(row.image_url);
      filename = await saveLocalImage(buffer, type, prefix + '-' + row.id);
      const localUrl = '/uploads/' + encodeURIComponent(filename);
      const update = pathColumn
        ? await db.query(
            `UPDATE public.${table} SET ${urlColumn}=$2, ${pathColumn}=$3 WHERE ${idColumn}=$1 AND ${urlColumn}=$4`,
            [row.id, localUrl, filename, row.image_url]
          )
        : await db.query(
            `UPDATE public.${table} SET ${urlColumn}=$2 WHERE ${idColumn}=$1 AND ${urlColumn}=$3`,
            [row.id, localUrl, row.image_url]
          );
      if (!update.rowCount) throw new Error('database_row_changed_during_migration');
      migrated++;
      console.log(`MIGRATED ${table} id=${row.id} -> ${filename}`);
    } catch (error) {
      if (filename) await fs.promises.unlink(path.join(uploadRoot, filename)).catch(() => {});
      failures.push({ table, id: row.id, error: error.message });
      console.error(`FAILED ${table} id=${row.id}: ${error.message}`);
    }
  }
  return { table, found: rows.length, migrated, skipped, failures };
}

(async () => {
  try {
    const results = [];
    const columns = await db.query(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema='public'
        AND ((table_name='game_days' AND column_name IN ('image_url','image_path'))
          OR (table_name='players' AND column_name='photo_url'))
    `);
    const available = new Set(columns.rows.map(row => row.table_name + '.' + row.column_name));

    if (available.has('game_days.image_url')) {
      results.push(await migrateColumn({
        table: 'game_days', idColumn: 'id', urlColumn: 'image_url',
        pathColumn: available.has('game_days.image_path') ? 'image_path' : null,
        prefix: 'game-day'
      }));
    }
    if (available.has('players.photo_url')) {
      results.push(await migrateColumn({
        table: 'players', idColumn: 'id', urlColumn: 'photo_url',
        prefix: 'player'
      }));
    }

    const total = results.reduce((sum, result) => sum + result.migrated, 0);
    const failed = results.reduce((sum, result) => sum + result.failures.length, 0);
    console.log('SUPABASE_IMAGE_MIGRATION_SUMMARY ' + JSON.stringify({ results, total_migrated: total, failed }));
    if (failed) {
      console.warn('Image migration is incomplete; original Supabase URLs were preserved. Deployment will continue.');
      console.warn('Resolve Supabase Storage access/billing, then rerun: node server/migrate-supabase-images.cjs');
    }
  } catch (error) {
    console.error('Supabase image migration aborted:', error.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
})();
