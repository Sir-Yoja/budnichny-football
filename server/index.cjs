require('dotenv').config({ path: __dirname + '/.env' });

const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const app = express();

const db = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD
});

const COOKIE_NAME = 'bf_session';
const SESSION_DAYS = 30;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

app.disable('x-powered-by');
// Express is behind the local Nginx reverse proxy.
app.set('trust proxy', 'loopback');

// Разрешаем браузерные запросы только с явно заданных адресов.
// Для запросов с того же домена CORS не требуется.
const configuredOrigins = (process.env.APP_ORIGINS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const productionOrigins = new Set([
  'https://tvoi-bf.ru',
  'http://tvoi-bf.ru',
  'https://www.tvoi-bf.ru',
  'http://www.tvoi-bf.ru'
]);
const allowedOrigins = new Set([...configuredOrigins, ...productionOrigins]);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // Start CSP in report-only mode to detect incompatibilities without breaking the live app.
  res.setHeader('Content-Security-Policy-Report-Only', "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; font-src 'self' https: data:; connect-src 'self' https: wss:; frame-src 'self' https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  next();
});

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    console.warn('Blocked CORS origin:', origin);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type']
}));
app.use(express.json({ limit: '1mb' }));

// General API abuse protection: 180 requests per IP per minute.
// Authentication endpoints keep their stricter dedicated limit as well.
const apiRateBuckets = new Map();
app.use('/api', (req, res, next) => {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const windowMs = 60 * 1000;
  const limit = 180;
  const bucket = apiRateBuckets.get(key);
  const current = !bucket || now - bucket.startedAt >= windowMs
    ? { startedAt: now, count: 0 }
    : bucket;
  current.count += 1;
  apiRateBuckets.set(key, current);
  if (apiRateBuckets.size > 5000) {
    for (const [ip, entry] of apiRateBuckets) {
      if (now - entry.startedAt >= windowMs) apiRateBuckets.delete(ip);
    }
  }
  res.setHeader('RateLimit-Limit', String(limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - current.count)));
  if (current.count > limit) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуй через минуту.' });
  }
  next();
});

function getCookie(req, name) {
  const cookies = (req.headers.cookie || '').split(';');

  for (const item of cookies) {
    const index = item.indexOf('=');
    if (index < 0) continue;

    const key = item.slice(0, index).trim();
    if (key === name) {
      try {
        return decodeURIComponent(item.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }

  return null;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function loadSessionUser(token, adminToken = null) {
  if (adminToken && adminToken.length <= 200) {
    const adminHash = hashToken(adminToken);
    const admin = await db.query(`
      SELECT u.id AS user_id,u.email,s.id::text AS session_id,'admin'::text AS role,
             u.linked_auth_user_id AS player_account_user_id,
             up.role AS player_role,up.linked_player_id,
             COALESCE(
               array_agg(DISTINCT i.provider) FILTER (WHERE i.provider IS NOT NULL),
               ARRAY[]::text[]
             ) AS providers
      FROM public.admin_sessions s
      JOIN public.admin_users u ON u.id=s.admin_user_id
      LEFT JOIN public.user_profiles up ON up.user_id=u.linked_auth_user_id
      LEFT JOIN auth.identities i ON i.user_id=u.linked_auth_user_id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>NOW() AND u.is_active=true
      GROUP BY u.id,u.email,s.id,u.linked_auth_user_id,up.role,up.linked_player_id
      LIMIT 1
    `,[adminHash]);
    if (admin.rows.length) {
      await db.query('UPDATE public.admin_sessions SET last_seen_at=NOW() WHERE token_hash=$1',[adminHash]);
      return admin.rows[0];
    }
  }
  if (!token || token.length > 200) return null;
  const tokenHash = hashToken(token);
  const result = await db.query(`
    SELECT
      u.id AS user_id,
      u.email,
      to_jsonb(s)->>'session_id' AS session_id,
      up.role,
      up.linked_player_id,
      COALESCE(
        array_agg(DISTINCT i.provider)
          FILTER (WHERE i.provider IS NOT NULL),
        ARRAY[]::text[]
      ) AS providers
    FROM public.app_sessions s
    JOIN auth.users u ON u.id = s.user_id
    LEFT JOIN public.user_profiles up ON up.user_id = u.id
    LEFT JOIN auth.identities i ON i.user_id = u.id
    WHERE s.token_hash = $1
      AND s.revoked_at IS NULL
      AND s.expires_at > NOW()
    GROUP BY u.id, u.email, to_jsonb(s)->>'session_id', up.role, up.linked_player_id
    LIMIT 1
  `, [tokenHash]);
  if (!result.rows.length) return null;
  await db.query(
    'UPDATE public.app_sessions SET last_seen_at = NOW() WHERE token_hash = $1',
    [tokenHash]
  );
  return result.rows[0];
}


function getAccountUserId(req) {
  return req.auth?.player_account_user_id || req.auth?.user_id;
}

async function requireAdmin(req, res, next) {
  try {
    const token = getCookie(req, 'bf_admin_session');
    if (!req.auth || !token) return res.status(403).json({ error: 'admin_required' });
    const sessionId = req.auth.session_id;
    if (!sessionId) return res.status(403).json({ error: 'admin_session_unavailable' });
    const verified = await db.query(`
      SELECT 1 FROM public.admin_login_codes
      WHERE admin_user_id=$1 AND session_id=$2
        AND verified_at IS NOT NULL AND verified_at>NOW()-INTERVAL '14 days'
      ORDER BY verified_at DESC LIMIT 1
    `, [req.auth.user_id, sessionId]);
    if (!verified.rows.length) return res.status(403).json({ error: 'admin_verification_required' });
    req.adminSessionId = sessionId;
    next();
  } catch (error) {
    console.error('Administrator authorization failed:', error.message);
    res.status(500).json({ error: 'admin_authorization_failed' });
  }
}
async function requireAuth(req, res, next) {
  try {
    const token = getCookie(req, COOKIE_NAME);
    const user = await loadSessionUser(token, getCookie(req, 'bf_admin_session'));
    if (!user) {
      if (token) clearSessionCookie(res);
      return res.status(401).json({ error: 'authentication_required' });
    }
    req.auth = user;
    next();
  } catch (error) {
    console.error('Authentication middleware failed:', error.message);
    res.status(500).json({ error: 'authentication_check_failed' });
  }
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`
  );
}

const uploadRoot = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const allowedImageTypes = new Set(['image/jpeg','image/png','image/webp','image/gif']);
app.use('/uploads', express.static(uploadRoot, {fallthrough:false, maxAge:'7d', immutable:true}));

// JPEG/PNG преобразуем в WebP на сервере. GIF сохраняем без перекодирования,
// чтобы не потерять анимацию; уже загруженный WebP также принимаем.
app.post('/api/admin/storage/game-day-images/:filename', requireAuth, requireAdmin,
  express.raw({type:[...allowedImageTypes],limit:'8mb'}), async (req,res)=>{
    const filename=String(req.params.filename||'');
    const ext=path.extname(filename).toLowerCase();
    const mimeExt={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif'};
    const safeName=/^game-day-\d+-\d+-[a-z0-9]+\.(jpg|jpeg|png|webp|gif)$/i.test(filename);
    if(!safeName||!mimeExt[ext]||req.headers['content-type']!==mimeExt[ext]||!Buffer.isBuffer(req.body)||!req.body.length)
      return res.status(400).json({error:'invalid_image_upload'});
    try{
      const metadata=await sharp(req.body,{animated:false}).metadata();
      const expectedFormat={'.jpg':'jpeg','.jpeg':'jpeg','.png':'png','.webp':'webp','.gif':'gif'}[ext];
      if(metadata.format!==expectedFormat) return res.status(400).json({error:'image_format_mismatch'});
      const outputName=['.jpg','.jpeg','.png'].includes(ext)?filename.replace(/\.(jpg|jpeg|png)$/i,'.webp'):filename;
      const output=expectedFormat==='jpeg'||expectedFormat==='png'
        ? await sharp(req.body).rotate().webp({quality:82,effort:4}).toBuffer()
        : req.body;
      await fs.promises.mkdir(uploadRoot,{recursive:true});
      const destination=path.join(uploadRoot,outputName);
      await fs.promises.writeFile(destination,output,{flag:'wx'});
      res.status(201).json({path:outputName,fullPath:'/uploads/'+encodeURIComponent(outputName),format:expectedFormat==='jpeg'||expectedFormat==='png'?'webp':expectedFormat,bytes:output.length});
    }catch(e){
      if(e.code==='EEXIST')return res.status(409).json({error:'image_already_exists'});
      if(e.message&&/unsupported|input buffer|format/i.test(e.message))return res.status(400).json({error:'invalid_image_data'});
      console.error('Image upload failed:',e.message);res.status(500).json({error:'image_upload_failed'});
    }
  });

app.delete('/api/admin/storage/game-day-images/:filename', requireAuth, requireAdmin, async (req,res)=>{
  const filename=path.basename(String(req.params.filename||''));
  if(!filename||filename==='.'||filename==='..')return res.status(400).json({error:'invalid_image_path'});
  try{
    await fs.promises.unlink(path.join(uploadRoot,filename));
    res.json({success:true,path:filename});
  }catch(e){if(e.code==='ENOENT')return res.status(404).json({error:'image_not_found'});console.error('Image delete failed:',e.message);res.status(500).json({error:'image_delete_failed'});}
});

app.get('/api/health', async (req, res) => {
  try {
    await db.query('SELECT NOW()');
    res.json({ status: 'ok', database: 'connected' });
  } catch (error) {
    console.error('Health check failed:', error.message);
    res.status(500).json({ error: 'Database connection failed' });
  }
});

// Проверка собственной серверной сессии
// Local email/password login for existing accounts. Password hashes are the existing
// Supabase bcrypt hashes, verified locally in PostgreSQL; no request is sent to Supabase Auth.
const adminLoginAttempts = new Map();
// The administrator uses a fully independent Beget identity and session store.
require('./admin-auth.cjs').registerAdminAuth(app, db);

app.post('/api/auth/login', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const submittedEmail = String(req.body?.email || '').trim().toLowerCase();
  const password = req.body?.password;
  if (!submittedEmail || typeof password !== 'string' || password.length < 1 || password.length > 1024) {
    return res.status(400).json({ error: 'invalid_credentials', message: 'Введите email и пароль.' });
  }
  const isAdminLogin = false;
  const loginEmail = submittedEmail;
  const ip = String(req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  const recentAttempts = (adminLoginAttempts.get(ip) || []).filter(time => time > now - 15 * 60 * 1000);
  if (recentAttempts.length >= 10) {
    return res.status(429).json({ error: 'login_rate_limited', message: 'Слишком много попыток. Попробуйте через 15 минут.' });
  }
  recentAttempts.push(now);
  adminLoginAttempts.set(ip, recentAttempts);
  try {
    const login = await db.query(`
      SELECT u.id, u.email,
        COALESCE(u.raw_app_meta_data -> 'providers', '[]'::jsonb) AS providers
      FROM auth.users u
      WHERE lower(u.email) = lower($1)
        AND ($2::uuid IS NULL OR u.id = $2::uuid)
        AND u.encrypted_password IS NOT NULL
        AND u.encrypted_password <> ''
        AND extensions.crypt($3, u.encrypted_password) = u.encrypted_password
      LIMIT 1
    `, [loginEmail, null, password]);
    if (!login.rows.length) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Неверный email или пароль.' });
    }
    adminLoginAttempts.delete(ip);
    const user = login.rows[0];
    const sessionId = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);
    const oldToken = getCookie(req, COOKIE_NAME);
    if (oldToken) {
      await db.query('UPDATE public.app_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL', [hashToken(oldToken)]);
    }
    await db.query(`
      INSERT INTO public.app_sessions (token_hash,user_id,expires_at,session_id)
      VALUES ($1,$2,$3,$4)
      ON CONFLICT (session_id) DO UPDATE SET
        token_hash=EXCLUDED.token_hash,user_id=EXCLUDED.user_id,
        expires_at=EXCLUDED.expires_at,revoked_at=NULL,last_seen_at=NOW()
    `, [hashToken(token), user.id, expiresAt, sessionId]);
    res.setHeader('Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS*86400}${COOKIE_SECURE?'; Secure':''}`);
    res.json({ success: true, user: {
      id: user.id,
      email: user.email,
      app_metadata: { providers: Array.isArray(user.providers) ? user.providers : [] },
      user_metadata: {}
    }});
  } catch (error) {
    console.error('Local email login failed:', error.message);
    res.status(503).json({ error: 'local_admin_login_unavailable',
      message: 'Локальная проверка пароля временно недоступна. Попробуйте позже.' });
  }
});


app.post('/api/auth/session', async (req, res) => {
  const accessToken = req.body?.access_token;
  if (typeof accessToken !== 'string' || accessToken.length < 20 || accessToken.length > 8192) {
    return res.status(400).json({ error: 'invalid_access_token' });
  }
  const supabaseUrl = (process.env.SUPABASE_URL || 'https://hucunqgqsspwjcvozzll.supabase.co').replace(/\/$/, '');
  const supabaseKey = process.env.SUPABASE_ANON_KEY || req.body?.supabase_key;
  if (!supabaseKey) return res.status(503).json({ error: 'supabase_auth_bridge_not_configured' });
  try {
    const verified = await fetch(supabaseUrl + '/auth/v1/user', {
      headers: { apikey: supabaseKey, Authorization: 'Bearer ' + accessToken }
    });
    if (!verified.ok) return res.status(401).json({ error: 'supabase_session_invalid' });
    const user = await verified.json();
    if (!user?.id) return res.status(401).json({ error: 'supabase_session_invalid' });
    // Preserve Supabase's verified auth session UUID so email verification and
    // Beget admin authorization refer to exactly the same login session.
    let claims;
    try { claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8')); }
    catch { return res.status(401).json({ error: 'supabase_session_invalid' }); }
    const authSessionId = claims?.session_id;
    if (typeof authSessionId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authSessionId)) {
      return res.status(401).json({ error: 'supabase_session_id_missing' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000);
    const oldToken = getCookie(req, COOKIE_NAME);
    if (oldToken) {
      await db.query('UPDATE public.app_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL', [hashToken(oldToken)]);
    }
    await db.query(`
      INSERT INTO public.app_sessions (token_hash,user_id,expires_at,session_id)
      VALUES ($1,$2,$3,$4)
      ON CONFLICT (session_id) DO UPDATE SET
        token_hash=EXCLUDED.token_hash,user_id=EXCLUDED.user_id,
        expires_at=EXCLUDED.expires_at,revoked_at=NULL,last_seen_at=NOW()
    `, [tokenHash,user.id,expiresAt,authSessionId]);
    res.setHeader('Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS*86400}${COOKIE_SECURE?'; Secure':''}`);
    const sessionUser = await loadSessionUser(token, getCookie(req, 'bf_admin_session'));
    res.json({ success:true, user:sessionUser && {
      id:sessionUser.user_id,email:sessionUser.email,role:sessionUser.role,
      linked_player_id:sessionUser.linked_player_id,providers:sessionUser.providers
    }});
  } catch (error) {
    console.error('Application session creation failed:', error.message);
    res.status(500).json({ error: 'application_session_creation_failed' });
  }
});

// Server-authoritative administrator status for the current Beget session.
// Email second-factor authentication is handled entirely by the Beget API.
const ADMIN_USER_ID = '888c101b-d99b-4e8c-8c68-ff0a7e61badd';
const ADMIN_LOGIN_EMAIL = String(process.env.ADMIN_LOGIN_EMAIL || 'scribbl.40t@gmail.com').trim().toLowerCase();
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || ADMIN_LOGIN_EMAIL).trim().toLowerCase();
const ADMIN_CODE_TTL_SECONDS = 300;

function adminCodeDigest(code) {
  const pepper = process.env.ADMIN_CODE_PEPPER;
  if (!pepper || pepper.length < 32) throw new Error('admin_code_pepper_not_configured');
  return crypto.createHmac('sha256', pepper).update(code).digest('hex');
}
function createAdminCode() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
}

app.get('/api/auth/admin-status', requireAuth, async (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try {
    const verified=await db.query(`SELECT 1 FROM public.admin_login_codes
      WHERE admin_user_id=$1 AND session_id=$2 AND verified_at>NOW()-INTERVAL '15 minutes'
      ORDER BY verified_at DESC LIMIT 1`,[req.auth.user_id,req.auth.session_id]);
    res.json({is_admin:true,verified:verified.rows.length>0});
  } catch(e) { res.status(500).json({error:'admin_status_lookup_failed'}); }
});

app.get('/api/auth/session', async (req, res) => {
  try {
    const token = getCookie(req, COOKIE_NAME);
    const user = await loadSessionUser(token, getCookie(req, 'bf_admin_session'));

    if (!user) {
      if (token) clearSessionCookie(res);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ authenticated: false });
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      authenticated: true,
      user
    });
  } catch (error) {
    console.error('Session check failed:', error.message);
    res.status(500).json({ error: 'Session check failed' });
  }
});



/**
 * Public badge metadata ported from get_player_account_badges().
 * Exposes only player ID and two public booleans.
 */
app.get('/api/player-account-badges', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        up.linked_player_id AS player_id,
        COALESCE(u.raw_app_meta_data -> 'providers', '[]'::jsonb) ? 'custom:telegram'
          AS telegram_connected,
        (u.id = '888c101b-d99b-4e8c-8c68-ff0a7e61badd'::uuid) AS is_admin
      FROM public.user_profiles up
      JOIN auth.users u ON u.id = up.user_id
      WHERE up.linked_player_id IS NOT NULL
      ORDER BY up.linked_player_id
    `);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Player account badges loading failed:', error.message);
    res.status(500).json({ error: 'player_account_badges_loading_failed' });
  }
});

// Публичные данные лиги: только необходимые поля.
// Статистика матчей публикуется только после одобрения модератором.
app.get('/api/league', async (req, res) => {
  try {
    const queries = await Promise.all([
      db.query(`SELECT id, name, position, photo_url, created_at,
                       is_goalkeeper, debuff_enabled, debuff_amount,
                       cancelled_absence_dates
                FROM public.players ORDER BY name`),
      db.query(`SELECT id, game_day_id, name, color, sort_order, created_at
                FROM public.teams ORDER BY sort_order`),
      db.query(`SELECT id, game_date::text AS game_date, game_time, place, notes, created_at,
                       image_url, image_path, attendance_entry_complete
                FROM public.game_days ORDER BY game_date DESC`),
      db.query(`SELECT id, game_day_id, team_a_id, team_b_id, score_a,
                       score_b, game_order, created_at
                FROM public.games ORDER BY game_order`),
      db.query(`SELECT id, game_day_id, player_id, team_id, goals, conceded,
                       assists, rating, created_at, own_goals, saves, goalkeeper
                FROM public.game_day_players`),
      db.query(`SELECT id, game_id, player_id, goals, assists, conceded,
                       own_goals, saves, goalkeeper, created_at, game_day_id,
                       team_id, status, reported_score_a, reported_score_b
                FROM public.game_player_stats
                WHERE status = 'approved'`),
      db.query(`SELECT id, match_date, match_time, place, team_a_name,
                       team_b_name, score_a, score_b, notes, created_at
                FROM public.matches ORDER BY match_date DESC`),
      db.query(`SELECT id, match_id, player_id, team, goals, assists,
                       rating, minutes, yellow_cards, red_cards, is_mvp, created_at
                FROM public.match_players`)
    ]);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      players: queries[0].rows,
      teams: queries[1].rows,
      game_days: queries[2].rows,
      games: queries[3].rows,
      game_day_players: queries[4].rows,
      game_player_stats: queries[5].rows,
      matches: queries[6].rows,
      match_players: queries[7].rows
    });
  } catch (error) {
    console.error('League data loading failed:', error.message);
    res.status(500).json({ error: 'League data loading failed' });
  }
});


// Public, immutable historical rating snapshots.
app.get('/api/rating-archives', async (req, res) => {
  try {
    const result = await db.query(
      'SELECT archive_key, title, snapshot, captured_at FROM public.rating_archives ORDER BY captured_at DESC'
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Rating archives loading failed:', error.message);
    res.status(500).json({ error: 'rating_archives_loading_failed' });
  }
});

/**
 * Минимальный account API. Данные профиля и заявок доступны только
 * владельцу сессии; административные поля и чужие записи не раскрываются.
 */

/** Administrative endpoints: every route requires the owner account and a
 * verified, session-bound email challenge. No generic table access is exposed.
 */

app.post('/api/admin/rating-archives', requireAuth, requireAdmin, async (req, res) => {
  const { archive_key, title, rows } = req.body || {};
  if (typeof archive_key !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(archive_key) ||
      typeof title !== 'string' || !title.trim() || title.length > 100 ||
      !Array.isArray(rows) || rows.length < 1 || rows.length > 500) {
    return res.status(400).json({ error: 'invalid_rating_archive' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.rating_archives (archive_key, title, snapshot, captured_by)
      VALUES ($1, $2, $3::jsonb, $4)
      ON CONFLICT (archive_key) DO UPDATE
        SET title = EXCLUDED.title,
            snapshot = EXCLUDED.snapshot,
            captured_by = EXCLUDED.captured_by,
            captured_at = NOW()
      RETURNING archive_key, title, snapshot, captured_at
    `, [archive_key, title.trim(), JSON.stringify(rows), req.auth.email || null]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Rating archive save failed:', error.message);
    res.status(500).json({ error: 'rating_archive_save_failed' });
  }
});

app.get('/api/admin/history', requireAuth, requireAdmin, async (req, res) => {
  const section = req.query.section;
  if (!['accounts','moderation'].includes(section)) {
    return res.status(400).json({ error: 'invalid_history_section' });
  }
  try {
    const result = await db.query(`
      SELECT id, section, action, description, target, details, actor_email, created_at
      FROM public.admin_action_history
      WHERE section = $1
      ORDER BY created_at DESC
      LIMIT 100
    `, [section]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Admin history loading failed:', error.message);
    res.status(500).json({ error: 'admin_history_loading_failed' });
  }
});

app.post('/api/admin/history', requireAuth, requireAdmin, async (req, res) => {
  const { section, action, description, target, details } = req.body || {};
  if (!['accounts','moderation'].includes(section) ||
      typeof action !== 'string' || !action.trim() || action.length > 100 ||
      typeof description !== 'string' || !description.trim() || description.length > 1000 ||
      (target != null && (typeof target !== 'string' || target.length > 300)) ||
      (details != null && (typeof details !== 'object' || Array.isArray(details)))) {
    return res.status(400).json({ error: 'invalid_admin_history_entry' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.admin_action_history
        (section, action, description, target, details, actor_email)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6)
      RETURNING id, section, action, description, target, details, actor_email, created_at
    `, [section, action.trim(), description.trim(), target || null,
         JSON.stringify(details || {}), req.auth.email || null]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Admin history write failed:', error.message);
    res.status(500).json({ error: 'admin_history_write_failed' });
  }
});

app.get('/api/admin/link-requests', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT r.id, r.user_id, r.player_id, r.status, r.note, r.review_note,
             r.created_at, r.reviewed_at, p.name AS player_name
      FROM public.player_link_requests r
      LEFT JOIN public.players p ON p.id = r.player_id
      WHERE r.status = 'pending'
      ORDER BY r.created_at ASC
      LIMIT 500
    `);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Admin link requests failed:', error.message);
    res.status(500).json({ error: 'admin_link_requests_failed' });
  }
});

app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT u.id AS user_id,
             COALESCE(admin.email, u.email) AS email,
             u.created_at,
             CASE WHEN admin.id IS NOT NULL THEN 'admin'
                  ELSE COALESCE(up.role, 'guest') END AS role,
             up.linked_player_id, p.name AS linked_player_name,
             COALESCE(
               array_agg(DISTINCT i.provider) FILTER (WHERE i.provider IS NOT NULL),
               ARRAY[]::text[]
             ) AS providers
      FROM auth.users u
      LEFT JOIN public.user_profiles up ON up.user_id = u.id
      LEFT JOIN public.players p ON p.id = up.linked_player_id
      LEFT JOIN public.admin_users admin
        ON admin.linked_auth_user_id = u.id AND admin.is_active = true
      LEFT JOIN auth.identities i ON i.user_id = u.id
      WHERE up.linked_player_id IS NOT NULL OR admin.id IS NOT NULL
      GROUP BY u.id, u.email, u.created_at, admin.id, admin.email,
               up.role, up.linked_player_id, p.name
      ORDER BY u.created_at DESC
      LIMIT 1000
    `);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Admin user directory failed:', error.message);
    res.status(500).json({ error: 'admin_user_directory_failed' });
  }
});

app.get('/api/admin/users/:id/auth-details', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT u.id AS user_id,
             COALESCE(admin.email,u.email) AS email,
             u.email AS auth_email,
             u.created_at,
             CASE WHEN EXISTS (
               SELECT 1 FROM auth.identities i
               WHERE i.user_id = u.id AND i.provider = 'custom:telegram'
             ) THEN 'telegram'
             WHEN u.email IS NOT NULL THEN 'email'
             ELSE 'other' END AS auth_provider,
             (SELECT i.identity_data->>'user_name'
                FROM auth.identities i
               WHERE i.user_id = u.id AND i.provider = 'custom:telegram'
               LIMIT 1) AS telegram_username,
             (SELECT i.identity_data->>'sub'
                FROM auth.identities i
               WHERE i.user_id = u.id AND i.provider = 'custom:telegram'
               LIMIT 1) AS telegram_id
      FROM auth.users u
      LEFT JOIN public.admin_users admin
        ON admin.linked_auth_user_id=u.id AND admin.is_active=true
      WHERE u.id = $1::uuid
      LIMIT 1
    `, [req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'user_not_found' });
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Admin auth details failed:', error.message);
    res.status(500).json({ error: 'admin_auth_details_failed' });
  }
});

app.post('/api/admin/invitations', requireAuth, requireAdmin, async (req, res) => {
  const maxUses = Number(req.body?.max_uses ?? 1);
  const ttlDays = Number(req.body?.ttl_days ?? 14);
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10 ||
      !Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 60) {
    return res.status(400).json({ error: 'invalid_invitation_settings' });
  }
  try {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const digest = hashToken(rawToken);
    await db.query(`
      INSERT INTO public.invitation_tokens(token_hash, created_by, max_uses, expires_at)
      VALUES($1,$2,$3,NOW() + ($4::text || ' days')::interval)
    `, [digest, req.auth.user_id, maxUses, ttlDays]);
    res.status(201).json({ token: rawToken, max_uses: maxUses, ttl_days: ttlDays });
  } catch (error) {
    console.error('Invitation creation failed:', error.message);
    res.status(500).json({ error: 'invitation_creation_failed' });
  }
});

// New Beget-native invitation creator. The legacy route above is retained only
// for compatibility; the admin interface now uses this independent table.
app.post('/api/admin/account-invitations', requireAuth, requireAdmin, async (req, res) => {
  const maxUses = Number(req.body?.max_uses ?? 1);
  const ttlDays = Number(req.body?.ttl_days ?? 14);
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10 ||
      !Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 60) {
    return res.status(400).json({ error: 'invalid_invitation_settings' });
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const digest = hashToken(rawToken);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`
      INSERT INTO public.account_invitation_codes
        (token_hash, created_by, max_uses, expires_at)
      VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 day'))
      RETURNING id, expires_at
    `, [digest, req.auth.user_id, maxUses, ttlDays]);
    await client.query('COMMIT');
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      token: rawToken,
      invitation_id: result.rows[0].id,
      max_uses: maxUses,
      ttl_days: ttlDays,
      expires_at: result.rows[0].expires_at
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    const diagnostic = {
      code: error?.code || null,
      message: error?.message || 'unknown_database_error',
      detail: error?.detail || null,
      constraint: error?.constraint || null,
      table: error?.table || null,
      column: error?.column || null
    };
    console.error('Beget invitation insert failed:', JSON.stringify(diagnostic));
    const code = error?.code ? String(error.code) : 'unknown';
    res.status(500).json({
      error: 'invitation_creation_failed',
      message: 'Не удалось сохранить приглашение в базе данных (код ' + code + ').'
    });
  } finally {
    client.release();
  }
});

app.post('/api/admin/link-requests/:id/review', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const decision = req.body?.decision;
  const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : null;
  if (!Number.isSafeInteger(id) || id <= 0 ||
      !['approved','rejected','needs_correction'].includes(decision)) {
    return res.status(400).json({ error: 'invalid_review_request' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT id, user_id, player_id, status FROM public.player_link_requests WHERE id=$1 FOR UPDATE',
      [id]
    );
    const request = locked.rows[0];
    if (!request || request.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'request_not_pending' });
    }
    if (decision === 'approved') {
      const conflict = await client.query(`
        SELECT 1 FROM public.user_profiles
        WHERE (linked_player_id=$1 AND user_id<>$2)
           OR (user_id=$2 AND linked_player_id IS NOT NULL AND linked_player_id<>$1)
        LIMIT 1
      `, [request.player_id, request.user_id]);
      if (conflict.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'account_or_player_already_linked' });
      }
      await client.query(`
        INSERT INTO public.user_profiles(user_id, role, linked_player_id)
        VALUES($1,'participant',$2)
        ON CONFLICT(user_id) DO UPDATE
        SET role='participant', linked_player_id=EXCLUDED.linked_player_id, updated_at=NOW()
      `, [request.user_id, request.player_id]);

      // Restore account ownership of historical submissions from the pre-reset account
      // when the same player card is approved for a replacement login.
      const previousOwners = await client.query(`
        SELECT backup.user_id
        FROM public.account_player_link_reset_backup backup
        JOIN public.account_link_reset_batches batch ON batch.id=backup.batch_id
        WHERE batch.reset_key='20261229_global_player_account_rebind_v1'
          AND backup.linked_player_id=$1
      `, [request.player_id]);
      const previousUserIds = previousOwners.rows.map(row => row.user_id);

      if (previousUserIds.length) {
        await client.query(`
          UPDATE public.game_player_stats
          SET submitted_by=$1
          WHERE player_id=$2 AND submitted_by = ANY($3::uuid[])
        `, [request.user_id, request.player_id, previousUserIds]);

        await client.query(`
          UPDATE public.game_player_stat_submissions
          SET submitted_by=$1
          WHERE player_id=$2 AND submitted_by = ANY($3::uuid[])
        `, [request.user_id, request.player_id, previousUserIds]);
      }

      // Reconnect only the previously linked sole site owner to player card 7.
      // No other administrator receives a player identity through this path.
      if (Number(request.player_id) === 7 && previousUserIds.length) {
        await client.query(`
          UPDATE public.admin_users admin
          SET linked_auth_user_id=$1, updated_at=NOW()
          WHERE admin.is_active=true
            AND (SELECT count(*) FROM public.admin_users WHERE is_active=true)=1
            AND admin.id IN (
              SELECT backup.admin_user_id
              FROM public.account_admin_link_reset_backup backup
              JOIN public.account_link_reset_batches batch ON batch.id=backup.batch_id
              WHERE batch.reset_key='20261229_global_player_account_rebind_v1'
                AND backup.linked_auth_user_id = ANY($2::uuid[])
            )
        `, [request.user_id, previousUserIds]);
      }
    }
    await client.query(`
      UPDATE public.player_link_requests
      SET status=$2, review_note=COALESCE($3, review_note),
          reviewed_by=$4, reviewed_at=NOW()
      WHERE id=$1
    `, [id, decision, note, req.auth.user_id]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Link request review failed:', error.message);
    res.status(500).json({ error: 'link_request_review_failed' });
  } finally {
    client.release();
  }
});

app.get('/api/admin/stats', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT s.id, s.game_id, s.game_day_id, s.player_id, s.team_id,
             s.goals, s.assists, s.own_goals, s.saves, s.conceded,
             s.goalkeeper, s.reported_score_a, s.reported_score_b,
             s.player_comment, s.status, s.moderation_note, s.submitted_by,
             s.created_at, p.name AS player_name
      FROM public.game_player_stat_submissions s
      LEFT JOIN public.players p ON p.id=s.player_id
      ORDER BY s.created_at DESC
      LIMIT 1000
    `);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Admin stats queue failed:', error.message);
    res.status(500).json({ error: 'admin_stats_queue_failed' });
  }
});

app.post('/api/admin/stats/:id/review', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const decision = req.body?.decision;
  const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : null;
  if (!Number.isSafeInteger(id) || id <= 0 ||
      !['approved','rejected','needs_correction'].includes(decision)) {
    return res.status(400).json({ error: 'invalid_stat_review' });
  }
  const result = await db.query(`
    UPDATE public.game_player_stats
    SET status=$2, moderation_note=NULLIF($3,'')
    WHERE id=$1 AND status='pending'
    RETURNING id, status
  `, [id, decision, note]);
  if (!result.rows.length) return res.status(409).json({ error: 'stat_not_pending_or_missing' });
  res.json(result.rows[0]);
});

app.patch('/api/admin/games/:id/score', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const a = req.body?.score_a;
  const b = req.body?.score_b;
  if (!Number.isSafeInteger(id) || id <= 0 ||
      !Number.isSafeInteger(a) || a < 0 ||
      !Number.isSafeInteger(b) || b < 0) {
    return res.status(400).json({ error: 'invalid_official_score' });
  }
  const result = await db.query(
    'UPDATE public.games SET score_a=$2, score_b=$3 WHERE id=$1 RETURNING id, score_a, score_b',
    [id, a, b]
  );
  if (!result.rows.length) return res.status(404).json({ error: 'game_not_found' });
  res.json(result.rows[0]);
});

// Explicit administrator CRUD for core league data.
app.post('/api/admin/players', requireAuth, requireAdmin, async (req, res) => {
  const { name, position, is_goalkeeper = false } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
      (position != null && (typeof position !== 'string' || position.length > 100)) ||
      typeof is_goalkeeper !== 'boolean') {
    return res.status(400).json({ error: 'invalid_player' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.players (name, position, is_goalkeeper)
      VALUES ($1,$2,$3)
      RETURNING id,name,position,photo_url,created_at,is_goalkeeper,debuff_enabled,debuff_amount,cancelled_absence_dates
    `, [name.trim(), position?.trim() || null, is_goalkeeper]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Player creation failed:', error.message);
    res.status(500).json({ error: 'player_creation_failed' });
  }
});

app.patch('/api/admin/players/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { name, position, is_goalkeeper, debuff_enabled, debuff_amount, cancelled_absence_dates } = req.body || {};
  if (!Number.isSafeInteger(id) || id <= 0 ||
      (name !== undefined && (typeof name !== 'string' || !name.trim() || name.trim().length > 100)) ||
      (position !== undefined && position !== null && typeof position !== 'string') ||
      (is_goalkeeper !== undefined && typeof is_goalkeeper !== 'boolean') ||
      (debuff_enabled !== undefined && typeof debuff_enabled !== 'boolean') ||
      (debuff_amount !== undefined && (!Number.isFinite(Number(debuff_amount)) || Number(debuff_amount) < 0 || Number(debuff_amount) > 10)) ||
      (cancelled_absence_dates !== undefined && (!Array.isArray(cancelled_absence_dates) || cancelled_absence_dates.some(x => typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x))))) {
    return res.status(400).json({ error: 'invalid_player_update' });
  }
  try {
    const result = await db.query(`
      UPDATE public.players SET
        name=COALESCE($2,name),
        position=CASE WHEN $3::boolean THEN $4 ELSE position END,
        is_goalkeeper=COALESCE($5,is_goalkeeper),
        debuff_enabled=COALESCE($6,debuff_enabled),
        debuff_amount=COALESCE($7,debuff_amount),
        cancelled_absence_dates=COALESCE($8::date[],cancelled_absence_dates)
      WHERE id=$1
      RETURNING id,name,position,photo_url,created_at,is_goalkeeper,debuff_enabled,debuff_amount,cancelled_absence_dates
    `, [id, name?.trim() ?? null, position !== undefined, position ?? null, is_goalkeeper ?? null,
         debuff_enabled ?? null, debuff_amount === undefined ? null : Number(debuff_amount),
         cancelled_absence_dates ?? null]);
    if (!result.rows.length) return res.status(404).json({ error: 'player_not_found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Player update failed:', error.message);
    res.status(500).json({ error: 'player_update_failed' });
  }
});

app.post('/api/admin/game-days', requireAuth, requireAdmin, async (req, res) => {
  const { game_date, game_time, place, notes } = req.body || {};
  if (typeof game_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(game_date) ||
      (game_time != null && typeof game_time !== 'string') ||
      (place != null && typeof place !== 'string') || (notes != null && typeof notes !== 'string')) {
    return res.status(400).json({ error: 'invalid_game_day' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.game_days (game_date,game_time,place,notes)
      VALUES ($1,$2,$3,$4)
      RETURNING id,game_date::text AS game_date,game_time,place,notes,created_at,image_url,image_path,attendance_entry_complete
    `, [game_date, game_time || null, place || null, notes || null]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    const diagnostic = {
      code: error?.code || null,
      message: error?.message || 'unknown_database_error',
      detail: error?.detail || null,
      constraint: error?.constraint || null,
      table: error?.table || null,
      column: error?.column || null
    };
    console.error('Game day creation failed:', JSON.stringify(diagnostic));

    if (error?.code === '23505') {
      return res.status(409).json({
        error: 'game_day_already_exists',
        message: 'На эту дату игровой день уже существует. Открой существующую запись или выбери другую дату.'
      });
    }
    if (error?.code === '42501') {
      return res.status(500).json({
        error: 'game_day_database_permission_denied',
        message: 'У серверной роли Beget пока нет нужных прав на создание игрового дня.'
      });
    }
    const code = error?.code ? String(error.code) : 'unknown';
    res.status(500).json({
      error: 'game_day_creation_failed',
      message: 'Не удалось сохранить игровой день (код ' + code + ').'
    });
  }
});

app.patch('/api/admin/game-days/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { game_date, game_time, place, notes } = req.body || {};
  if (!Number.isSafeInteger(id) || id <= 0 ||
      (game_date !== undefined && (typeof game_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(game_date))) ||
      (game_time !== undefined && game_time !== null && typeof game_time !== 'string') ||
      (place !== undefined && place !== null && typeof place !== 'string') ||
      (notes !== undefined && notes !== null && typeof notes !== 'string')) {
    return res.status(400).json({ error: 'invalid_game_day_update' });
  }
  try {
    const result = await db.query(`
      UPDATE public.game_days SET game_date=COALESCE($2,game_date),
        game_time=CASE WHEN $3::boolean THEN $4 ELSE game_time END,
        place=CASE WHEN $5::boolean THEN $6 ELSE place END,
        notes=CASE WHEN $7::boolean THEN $8 ELSE notes END
      WHERE id=$1
      RETURNING id,game_date::text AS game_date,game_time,place,notes,created_at,image_url,image_path,attendance_entry_complete
    `, [id,game_date ?? null,game_time !== undefined,game_time ?? null,
         place !== undefined,place ?? null,notes !== undefined,notes ?? null]);
    if (!result.rows.length) return res.status(404).json({ error: 'game_day_not_found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Game day update failed:', error.message);
    res.status(500).json({ error: 'game_day_update_failed' });
  }
});

app.patch('/api/admin/game-days/:id/image', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);const {image_path}=req.body||{};
  if(!Number.isSafeInteger(id)||id<1||typeof image_path!=='string'||!image_path.trim()||image_path.length>255||
    image_path.includes('..')||image_path.includes('/')||image_path.includes('\\'))return res.status(400).json({error:'invalid_game_day_image'});
  const imageUrl='/uploads/'+encodeURIComponent(image_path);
  try{
    const r=await db.query(`UPDATE public.game_days SET image_path=$2,image_url=$3
      WHERE id=$1 RETURNING id,image_url,image_path`,[id,image_path,imageUrl]);
    if(!r.rows.length)return res.status(404).json({error:'game_day_not_found'});
    res.json(r.rows[0]);
  }catch(e){console.error('Game day image update failed:',e.message);res.status(500).json({error:'game_day_image_update_failed'});}
});

app.delete('/api/admin/game-days/:id/image', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'invalid_game_day_id'});
  try{
    const result=await db.query('UPDATE public.game_days SET image_url=NULL,image_path=NULL WHERE id=$1 RETURNING id,image_path',[id]);
    if(!result.rows.length)return res.status(404).json({error:'game_day_not_found'});
    const oldPath=String(req.body?.image_path||'');
    const filename=path.basename(oldPath);
    if(filename&&filename!=='.'&&filename!=='..'){
      try{await fs.promises.unlink(path.join(uploadRoot,filename));}
      catch(e){if(e.code!=='ENOENT')console.warn('Old game-day image cleanup failed:',e.message);}
    }
    res.json({success:true,id});
  }catch(error){console.error('Game-day image clear failed:',error.message);res.status(500).json({error:'game_day_image_clear_failed'});}
});

app.post('/api/admin/teams', requireAuth, requireAdmin, async (req, res) => {
  const { game_day_id, name, color, sort_order = 0 } = req.body || {};
  if (!Number.isSafeInteger(Number(game_day_id)) || Number(game_day_id) <= 0 ||
      typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
      (color != null && typeof color !== 'string') || !Number.isFinite(Number(sort_order))) {
    return res.status(400).json({ error: 'invalid_team' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.teams (game_day_id,name,color,sort_order)
      VALUES ($1,$2,$3,$4)
      RETURNING id,game_day_id,name,color,sort_order,created_at
    `, [Number(game_day_id),name.trim(),color || null,Number(sort_order)]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Team creation failed:', error.message);
    res.status(500).json({ error: 'team_creation_failed' });
  }
});

app.post('/api/admin/games', requireAuth, requireAdmin, async (req, res) => {
  const { game_day_id, team_a_id, team_b_id, score_a = 0, score_b = 0, game_order = 0 } = req.body || {};
  const ints=[game_day_id,team_a_id,team_b_id,score_a,score_b,game_order].map(Number);
  if (ints.some(x => !Number.isSafeInteger(x) || x < 0) || ints[0] < 1 || ints[1] < 1 || ints[2] < 1 || ints[1] === ints[2]) {
    return res.status(400).json({ error: 'invalid_game' });
  }
  try {
    const result = await db.query(`
      INSERT INTO public.games (game_day_id,team_a_id,team_b_id,score_a,score_b,game_order)
      VALUES ($1,$2,$3,$4,$5,$6)
      RETURNING id,game_day_id,team_a_id,team_b_id,score_a,score_b,game_order,created_at
    `, ints);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Game creation failed:', error.message);
    res.status(500).json({ error: 'game_creation_failed' });
  }
});

app.delete('/api/admin/teams/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'invalid_team_id'});
  try{
    const r=await db.query('DELETE FROM public.teams WHERE id=$1 RETURNING id',[id]);
    if(!r.rows.length)return res.status(404).json({error:'team_not_found'});
    res.json({success:true,id:r.rows[0].id});
  }catch(e){console.error('Team deletion failed:',e.message);res.status(409).json({error:'team_delete_conflict'});}
});

app.patch('/api/admin/games/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  const {team_a_id,team_b_id,score_a,score_b,game_order}=req.body||{};
  const values=[team_a_id,team_b_id,score_a,score_b,game_order];
  if(!Number.isSafeInteger(id)||id<1||values.some(v=>v!==undefined&&(!Number.isSafeInteger(Number(v))||Number(v)<0))||
    (team_a_id!==undefined&&Number(team_a_id)<1)||(team_b_id!==undefined&&Number(team_b_id)<1)||
    (team_a_id!==undefined&&team_b_id!==undefined&&Number(team_a_id)===Number(team_b_id)))
    return res.status(400).json({error:'invalid_game_update'});
  try{
    const r=await db.query(`UPDATE public.games SET
      team_a_id=COALESCE($2,team_a_id),team_b_id=COALESCE($3,team_b_id),
      score_a=COALESCE($4,score_a),score_b=COALESCE($5,score_b),
      game_order=COALESCE($6,game_order)
      WHERE id=$1 RETURNING id,game_day_id,team_a_id,team_b_id,score_a,score_b,game_order,created_at`,
      [id,team_a_id===undefined?null:Number(team_a_id),team_b_id===undefined?null:Number(team_b_id),
       score_a===undefined?null:Number(score_a),score_b===undefined?null:Number(score_b),
       game_order===undefined?null:Number(game_order)]);
    if(!r.rows.length)return res.status(404).json({error:'game_not_found'});
    res.json(r.rows[0]);
  }catch(e){console.error('Game update failed:',e.message);res.status(500).json({error:'game_update_failed'});}
});

app.post('/api/admin/game-day-players', requireAuth, requireAdmin, async (req,res)=>{
  const {game_day_id,player_id,team_id,goals=0,conceded=0,assists=0,own_goals=0,saves=0,goalkeeper=false}=req.body||{};
  const ids=[game_day_id,player_id,team_id].map(Number);
  const stats=[goals,conceded,assists,own_goals,saves].map(Number);
  if(ids.some(x=>!Number.isSafeInteger(x)||x<1)||stats.some(x=>!Number.isSafeInteger(x)||x<0)||
    typeof goalkeeper!=='boolean')return res.status(400).json({error:'invalid_roster_player'});
  try{
    const r=await db.query(`INSERT INTO public.game_day_players
      (game_day_id,player_id,team_id,goals,conceded,assists,own_goals,saves,goalkeeper)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,game_day_id,player_id,team_id,goals,conceded,assists,own_goals,saves,goalkeeper,created_at`,
      [...ids,...stats,goalkeeper]);
    res.status(201).json(r.rows[0]);
  }catch(e){console.error('Roster player creation failed:',e.message);res.status(409).json({error:'roster_player_creation_failed'});}
});

app.put('/api/admin/game-days/:id/roster', requireAuth, requireAdmin, async (req,res)=>{
  const gameDayId=Number(req.params.id);const rows=req.body?.players;
  if(!Number.isSafeInteger(gameDayId)||gameDayId<1||!Array.isArray(rows)||rows.length>100)
    return res.status(400).json({error:'invalid_roster_payload'});
  const seen=new Set();
  for(const p of rows){
    const playerId=Number(p?.player_id),teamId=Number(p?.team_id);
    const stats=['goals','conceded','assists','own_goals','saves'].map(k=>Number(p?.[k]??0));
    if(!Number.isSafeInteger(playerId)||playerId<1||!Number.isSafeInteger(teamId)||teamId<1||
      seen.has(playerId)||stats.some(x=>!Number.isSafeInteger(x)||x<0)||
      (p?.goalkeeper!==undefined&&typeof p.goalkeeper!=='boolean'))
      return res.status(400).json({error:'invalid_roster_player'});
    seen.add(playerId);
  }
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const saved=[];
    for(const p of rows){
      const r=await client.query(`INSERT INTO public.game_day_players
        (game_day_id,player_id,team_id,goals,conceded,assists,own_goals,saves,goalkeeper)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(game_day_id,player_id) DO UPDATE SET
          team_id=EXCLUDED.team_id,goals=EXCLUDED.goals,conceded=EXCLUDED.conceded,
          assists=EXCLUDED.assists,own_goals=EXCLUDED.own_goals,saves=EXCLUDED.saves,
          goalkeeper=EXCLUDED.goalkeeper
        RETURNING id,game_day_id,player_id,team_id,goals,conceded,assists,own_goals,saves,goalkeeper,created_at`,
        [gameDayId,Number(p.player_id),Number(p.team_id),Number(p.goals??0),Number(p.conceded??0),
         Number(p.assists??0),Number(p.own_goals??0),Number(p.saves??0),!!p.goalkeeper]);
      saved.push(r.rows[0]);
    }
    const ids=[...seen];
    if(ids.length)await client.query('DELETE FROM public.game_day_players WHERE game_day_id=$1 AND NOT (player_id=ANY($2::bigint[]))',[gameDayId,ids]);
    else await client.query('DELETE FROM public.game_day_players WHERE game_day_id=$1',[gameDayId]);
    await client.query('COMMIT');
    res.json(saved);
  }catch(e){await client.query('ROLLBACK');console.error('Roster replacement failed:',e.message);res.status(500).json({error:'roster_replacement_failed'});}
  finally{client.release();}
});

app.patch('/api/admin/game-day-players/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);const p=req.body||{};
  const numeric=['team_id','goals','conceded','assists','own_goals','saves'];
  if(!Number.isSafeInteger(id)||id<1||numeric.some(k=>p[k]!==undefined&&(!Number.isSafeInteger(Number(p[k]))||Number(p[k])<(k==='team_id'?1:0)))||
    (p.goalkeeper!==undefined&&typeof p.goalkeeper!=='boolean'))return res.status(400).json({error:'invalid_roster_update'});
  try{
    const r=await db.query(`UPDATE public.game_day_players SET
      team_id=COALESCE($2,team_id),goals=COALESCE($3,goals),conceded=COALESCE($4,conceded),
      assists=COALESCE($5,assists),own_goals=COALESCE($6,own_goals),saves=COALESCE($7,saves),
      goalkeeper=COALESCE($8,goalkeeper)
      WHERE id=$1 RETURNING id,game_day_id,player_id,team_id,goals,conceded,assists,own_goals,saves,goalkeeper,created_at`,
      [id,...numeric.map(k=>p[k]===undefined?null:Number(p[k])),p.goalkeeper??null]);
    if(!r.rows.length)return res.status(404).json({error:'roster_player_not_found'});
    res.json(r.rows[0]);
  }catch(e){console.error('Roster player update failed:',e.message);res.status(500).json({error:'roster_player_update_failed'});}
});

app.delete('/api/admin/game-day-players/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'invalid_roster_player_id'});
  try{
    const r=await db.query('DELETE FROM public.game_day_players WHERE id=$1 RETURNING id',[id]);
    if(!r.rows.length)return res.status(404).json({error:'roster_player_not_found'});
    res.json({success:true,id:r.rows[0].id});
  }catch(e){console.error('Roster player deletion failed:',e.message);res.status(409).json({error:'roster_player_delete_conflict'});}
});

app.post('/api/admin/matches', requireAuth, requireAdmin, async (req,res)=>{
  const {match_date,match_time,place,team_a_name,team_b_name,score_a=0,score_b=0,notes}=req.body||{};
  if(typeof match_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(match_date)||
    typeof team_a_name!=='string'||!team_a_name.trim()||typeof team_b_name!=='string'||!team_b_name.trim()||
    !Number.isSafeInteger(Number(score_a))||Number(score_a)<0||!Number.isSafeInteger(Number(score_b))||Number(score_b)<0||
    [match_time,place,notes].some(x=>x!=null&&typeof x!=='string'))return res.status(400).json({error:'invalid_match'});
  try{
    const r=await db.query(`INSERT INTO public.matches
      (match_date,match_time,place,team_a_name,team_b_name,score_a,score_b,notes)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id,match_date,match_time,place,team_a_name,team_b_name,score_a,score_b,notes,created_at`,
      [match_date,match_time||null,place||null,team_a_name.trim(),team_b_name.trim(),Number(score_a),Number(score_b),notes||null]);
    res.status(201).json(r.rows[0]);
  }catch(e){console.error('Match creation failed:',e.message);res.status(500).json({error:'match_creation_failed'});}
});

app.patch('/api/admin/matches/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id),p=req.body||{};
  if(!Number.isSafeInteger(id)||id<1||
    (p.match_date!==undefined&&(typeof p.match_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.match_date)))||
    ['match_time','place','team_a_name','team_b_name','notes'].some(k=>p[k]!==undefined&&p[k]!==null&&typeof p[k]!=='string')||
    ['score_a','score_b'].some(k=>p[k]!==undefined&&(!Number.isSafeInteger(Number(p[k]))||Number(p[k])<0)))return res.status(400).json({error:'invalid_match_update'});
  try{
    const r=await db.query(`UPDATE public.matches SET
      match_date=COALESCE($2,match_date),
      match_time=CASE WHEN $3::boolean THEN $4 ELSE match_time END,
      place=CASE WHEN $5::boolean THEN $6 ELSE place END,
      team_a_name=COALESCE($7,team_a_name),team_b_name=COALESCE($8,team_b_name),
      score_a=COALESCE($9,score_a),score_b=COALESCE($10,score_b),
      notes=CASE WHEN $11::boolean THEN $12 ELSE notes END
      WHERE id=$1 RETURNING id,match_date,match_time,place,team_a_name,team_b_name,score_a,score_b,notes,created_at`,
      [id,p.match_date??null,p.match_time!==undefined,p.match_time??null,p.place!==undefined,p.place??null,
       p.team_a_name?.trim()??null,p.team_b_name?.trim()??null,p.score_a===undefined?null:Number(p.score_a),
       p.score_b===undefined?null:Number(p.score_b),p.notes!==undefined,p.notes??null]);
    if(!r.rows.length)return res.status(404).json({error:'match_not_found'});
    res.json(r.rows[0]);
  }catch(e){console.error('Match update failed:',e.message);res.status(500).json({error:'match_update_failed'});}
});

app.delete('/api/admin/matches/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'invalid_match_id'});
  try{const r=await db.query('DELETE FROM public.matches WHERE id=$1 RETURNING id',[id]);if(!r.rows.length)return res.status(404).json({error:'match_not_found'});res.json({success:true,id:r.rows[0].id});}
  catch(e){console.error('Match deletion failed:',e.message);res.status(409).json({error:'match_delete_conflict'});}
});

app.post('/api/admin/match-players', requireAuth, requireAdmin, async (req,res)=>{
  const p=req.body||{};
  const {match_id,player_id,team,goals=0,assists=0,rating=0,minutes=0,yellow_cards=0,red_cards=0,is_mvp=false}=p;
  const ints=[match_id,player_id,goals,assists,minutes,yellow_cards,red_cards].map(Number);
  if(ints.some(x=>!Number.isSafeInteger(x)||x<0)||ints[0]<1||ints[1]<1||
    (team!=null&&typeof team!=='string')||!Number.isFinite(Number(rating))||typeof is_mvp!=='boolean')return res.status(400).json({error:'invalid_match_player'});
  try{
    const r=await db.query(`INSERT INTO public.match_players
      (match_id,player_id,team,goals,assists,rating,minutes,yellow_cards,red_cards,is_mvp)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      RETURNING id,match_id,player_id,team,goals,assists,rating,minutes,yellow_cards,red_cards,is_mvp,created_at`,
      [Number(match_id),Number(player_id),team||null,Number(goals),Number(assists),Number(rating),Number(minutes),Number(yellow_cards),Number(red_cards),is_mvp]);
    res.status(201).json(r.rows[0]);
  }catch(e){console.error('Match player creation failed:',e.message);res.status(409).json({error:'match_player_creation_failed'});}
});

app.patch('/api/admin/match-players/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id),p=req.body||{};
  const fields=['goals','assists','minutes','yellow_cards','red_cards'];
  if(!Number.isSafeInteger(id)||id<1||fields.some(k=>p[k]!==undefined&&(!Number.isSafeInteger(Number(p[k]))||Number(p[k])<0))||
    (p.rating!==undefined&&!Number.isFinite(Number(p.rating)))||(p.team!==undefined&&p.team!==null&&typeof p.team!=='string')||
    (p.is_mvp!==undefined&&typeof p.is_mvp!=='boolean'))return res.status(400).json({error:'invalid_match_player_update'});
  try{
    const r=await db.query(`UPDATE public.match_players SET
      team=CASE WHEN $2::boolean THEN $3 ELSE team END,
      goals=COALESCE($4,goals),assists=COALESCE($5,assists),rating=COALESCE($6,rating),
      minutes=COALESCE($7,minutes),yellow_cards=COALESCE($8,yellow_cards),
      red_cards=COALESCE($9,red_cards),is_mvp=COALESCE($10,is_mvp)
      WHERE id=$1 RETURNING id,match_id,player_id,team,goals,assists,rating,minutes,yellow_cards,red_cards,is_mvp,created_at`,
      [id,p.team!==undefined,p.team??null,p.goals===undefined?null:Number(p.goals),p.assists===undefined?null:Number(p.assists),
       p.rating===undefined?null:Number(p.rating),p.minutes===undefined?null:Number(p.minutes),
       p.yellow_cards===undefined?null:Number(p.yellow_cards),p.red_cards===undefined?null:Number(p.red_cards),p.is_mvp??null]);
    if(!r.rows.length)return res.status(404).json({error:'match_player_not_found'});
    res.json(r.rows[0]);
  }catch(e){console.error('Match player update failed:',e.message);res.status(500).json({error:'match_player_update_failed'});}
});

app.delete('/api/admin/match-players/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'invalid_match_player_id'});
  try{const r=await db.query('DELETE FROM public.match_players WHERE id=$1 RETURNING id',[id]);if(!r.rows.length)return res.status(404).json({error:'match_player_not_found'});res.json({success:true,id:r.rows[0].id});}
  catch(e){console.error('Match player deletion failed:',e.message);res.status(409).json({error:'match_player_delete_conflict'});}
});

// Atomic replacement of a complete game day: teams, games and daily roster/statistics.
async function getClearedMatchTotals(client, dayId, gameIds) {
  if (!Array.isArray(gameIds) || !gameIds.length) return [];
  const result = await client.query(`
    SELECT player_id,
      COALESCE(SUM(goals),0)::integer AS goals,
      COALESCE(SUM(assists),0)::integer AS assists,
      COALESCE(SUM(conceded),0)::integer AS conceded,
      COALESCE(SUM(own_goals),0)::integer AS own_goals,
      COALESCE(SUM(saves),0)::integer AS saves
    FROM public.game_player_stats
    WHERE game_day_id=$1 AND game_id=ANY($2::bigint[])
    GROUP BY player_id
  `, [dayId, gameIds]);
  return result.rows;
}

async function subtractClearedMatchTotalsFromDayRoster(client, dayId, rows) {
  for (const row of rows || []) {
    await client.query(`
      UPDATE public.game_day_players SET
        goals=GREATEST(0,COALESCE(goals,0)-$3),
        assists=GREATEST(0,COALESCE(assists,0)-$4),
        conceded=GREATEST(0,COALESCE(conceded,0)-$5),
        own_goals=GREATEST(0,COALESCE(own_goals,0)-$6),
        saves=GREATEST(0,COALESCE(saves,0)-$7)
      WHERE game_day_id=$1 AND player_id=$2
    `, [dayId, Number(row.player_id), Number(row.goals||0), Number(row.assists||0),
         Number(row.conceded||0), Number(row.own_goals||0), Number(row.saves||0)]);
  }
  return (rows || []).length;
}

app.put('/api/admin/game-days/:id/complete', requireAuth, requireAdmin, async (req, res) => {
  const dayId = Number(req.params.id);
  const body = req.body || {};
  const { game_date, game_time, place, teams: teamRows, games: gameRows, players: playerRows } = body;
  // PostgreSQL DATE values can reach the browser as ISO date-time strings.
  // Accept both YYYY-MM-DD and ISO strings, then persist the canonical date only.
  const normalizedGameDate = typeof game_date === 'string' ? game_date.slice(0, 10) : '';
  const parsedGameDate = /^\d{4}-\d{2}-\d{2}$/.test(normalizedGameDate)
    ? new Date(normalizedGameDate + 'T00:00:00.000Z') : null;
  const validGameDate = !!parsedGameDate &&
    !Number.isNaN(parsedGameDate.getTime()) &&
    parsedGameDate.toISOString().slice(0, 10) === normalizedGameDate;
  const clear_match_details = body.clear_match_details === true;
  const clear_changed_game_stats = body.clear_changed_game_stats === true;
  const validCount = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0;
  const invalidFields = [];
  if (!Number.isSafeInteger(dayId) || dayId <= 0) invalidFields.push('game_day_id');
  if (!validGameDate) invalidFields.push('game_date');
  if (!Array.isArray(teamRows) || teamRows.length < 2 || teamRows.length > 4) invalidFields.push('teams');
  if (!Array.isArray(gameRows)) invalidFields.push('games');
  if (!Array.isArray(playerRows)) invalidFields.push('players');
  if (invalidFields.length) {
    return res.status(400).json({
      error: 'invalid_game_day_payload',
      message: 'Некорректные данные игрового дня: ' + invalidFields.join(', ') + '.',
      invalid_fields: invalidFields
    });
  }
  if (teamRows.some((t,i) => typeof t.name !== 'string' || !t.name.trim() ||
      t.name.trim().length > 80 || !validCount(t.sort_order ?? i+1))) {
    return res.status(400).json({ error: 'invalid_team_payload' });
  }
  if (playerRows.some(p => !validCount(p.player_id) || Number(p.player_id) < 1 ||
      !Number.isSafeInteger(Number(p.team_id)) || Number(p.team_id) === 0 ||
      ['goals','assists','conceded','own_goals','saves'].some(k => !validCount(p[k] ?? 0)) ||
      (p.goalkeeper !== undefined && typeof p.goalkeeper !== 'boolean'))) {
    return res.status(400).json({ error: 'invalid_daily_player_payload' });
  }
  if (gameRows.some(g => !validCount(g.score_a) || !validCount(g.score_b) ||
      !validCount(g.game_order) || !Number.isSafeInteger(Number(g.team_a_id)) || Number(g.team_a_id) === 0 || !Number.isSafeInteger(Number(g.team_b_id)) || Number(g.team_b_id) === 0 ||
      Number(g.team_a_id) === Number(g.team_b_id))) {
    return res.status(400).json({ error: 'invalid_game_payload' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const day = await client.query('SELECT id FROM public.game_days WHERE id=$1 FOR UPDATE', [dayId]);
    if (!day.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'game_day_not_found' });
    }
    const existingTeams = await client.query('SELECT id FROM public.teams WHERE game_day_id=$1', [dayId]);
    const existingGames = await client.query('SELECT id,team_a_id,team_b_id,score_a,score_b FROM public.games WHERE game_day_id=$1', [dayId]);
    const teamMap = new Map();
    for (let i=0;i<teamRows.length;i++) {
      const t=teamRows[i];
      const id=Number(t.id);
      if (Number.isSafeInteger(id) && id>0 && existingTeams.rows.some(x=>Number(x.id)===id)) {
        const updated=await client.query(
          'UPDATE public.teams SET name=$2,color=$3,sort_order=$4 WHERE id=$1 AND game_day_id=$5 RETURNING id',
          [id,t.name.trim(),t.color || null,Number(t.sort_order ?? i+1),dayId]
        );
        teamMap.set(String(t.id), Number(updated.rows[0].id));
      } else {
        const inserted=await client.query(
          'INSERT INTO public.teams(game_day_id,name,color,sort_order) VALUES($1,$2,$3,$4) RETURNING id',
          [dayId,t.name.trim(),t.color || null,Number(t.sort_order ?? i+1)]
        );
        teamMap.set(String(t.id), Number(inserted.rows[0].id));
      }
    }
    const resolveTeam = id => teamMap.get(String(id)) || (existingTeams.rows.some(x=>Number(x.id)===Number(id)) ? Number(id) : null);
    const keptGameIds = new Set();
    const changedGameIds = new Set();
    for (let i=0;i<gameRows.length;i++) {
      const g=gameRows[i];
      const a=resolveTeam(g.team_a_id), b=resolveTeam(g.team_b_id);
      if (!a || !b || a===b) throw new Error('game_team_mismatch');
      const id=Number(g.id);
      if (Number.isSafeInteger(id) && id>0 && existingGames.rows.some(x=>Number(x.id)===id)) {
        const before=existingGames.rows.find(x=>Number(x.id)===id);
        if (Number(before.team_a_id)!==a || Number(before.team_b_id)!==b ||
            Number(before.score_a)!==Number(g.score_a) || Number(before.score_b)!==Number(g.score_b)) changedGameIds.add(id);
        await client.query(
          'UPDATE public.games SET team_a_id=$2,team_b_id=$3,score_a=$4,score_b=$5,game_order=$6 WHERE id=$1 AND game_day_id=$7',
          [id,a,b,Number(g.score_a),Number(g.score_b),Number(g.game_order ?? i+1),dayId]
        );
        keptGameIds.add(id);
      } else {
        const inserted=await client.query(
          'INSERT INTO public.games(game_day_id,team_a_id,team_b_id,score_a,score_b,game_order) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
          [dayId,a,b,Number(g.score_a),Number(g.score_b),Number(g.game_order ?? i+1)]
        );
        keptGameIds.add(Number(inserted.rows[0].id));
      }
    }
    const removedGameIds=existingGames.rows.map(x=>Number(x.id)).filter(id=>!keptGameIds.has(id));
    const affectedStatGameIds=[...new Set([...removedGameIds,...(clear_changed_game_stats?[...changedGameIds]:[])])];
    // Capture the contribution of every match whose detailed stats are about
    // to be cleared. The day-level rows are also the source for player ratings,
    // so they must lose exactly those contributions when a match is removed or reset.
    const clearedMatchTotals = clear_match_details
      ? []
      : await getClearedMatchTotals(client, dayId, affectedStatGameIds);
    if (clear_match_details) {
      await client.query('DELETE FROM public.game_player_stats WHERE game_day_id=$1',[dayId]);
    } else if (affectedStatGameIds.length) {
      await client.query('DELETE FROM public.game_player_stats WHERE game_id=ANY($1::bigint[])',[affectedStatGameIds]);
    }
    if (removedGameIds.length) {
      await client.query('DELETE FROM public.games WHERE id=ANY($1::bigint[]) AND game_day_id=$2',[removedGameIds,dayId]);
    }
    const selectedPlayers=new Set();
    for (const p of playerRows) {
      const teamId=resolveTeam(p.team_id);
      if (!teamId) throw new Error('daily_player_team_mismatch');
      selectedPlayers.add(Number(p.player_id));
      await client.query(`
        INSERT INTO public.game_day_players
          (game_day_id,player_id,team_id,goals,assists,conceded,own_goals,saves,goalkeeper)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(game_day_id,player_id) DO UPDATE SET
          team_id=EXCLUDED.team_id,goals=EXCLUDED.goals,assists=EXCLUDED.assists,
          conceded=EXCLUDED.conceded,own_goals=EXCLUDED.own_goals,
          saves=EXCLUDED.saves,goalkeeper=EXCLUDED.goalkeeper
      `,[dayId,Number(p.player_id),teamId,Number(p.goals||0),Number(p.assists||0),
          Number(p.conceded||0),Number(p.own_goals||0),Number(p.saves||0),!!p.goalkeeper]);
    }
    await client.query(
      'DELETE FROM public.game_day_players WHERE game_day_id=$1 AND NOT (player_id=ANY($2::bigint[]))',
      [dayId,[...selectedPlayers]]
    );
    const dayPlayersAdjusted = await subtractClearedMatchTotalsFromDayRoster(client, dayId, clearedMatchTotals);
    const keptTeamIds=[...teamMap.values()];
    await client.query(
      'DELETE FROM public.teams WHERE game_day_id=$1 AND NOT (id=ANY($2::bigint[]))',
      [dayId,keptTeamIds]
    );
    await client.query(
      'UPDATE public.game_days SET game_date=$2,game_time=$3,place=$4,attendance_entry_complete=$5 WHERE id=$1',
      [dayId,normalizedGameDate,game_time || null,place || null,gameRows.length>0&&playerRows.length>0]
    );
    await client.query('COMMIT');
    res.json({ success:true, game_day_id:dayId, attendance_entry_complete:gameRows.length>0&&playerRows.length>0,
      teams_saved:teamMap.size, games_saved:keptGameIds.size, players_saved:selectedPlayers.size,
      removed_games:removedGameIds.length, cleared_match_details:clear_match_details,
      day_players_adjusted:dayPlayersAdjusted });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Complete game day save failed:',error.message);
    res.status(error.message==='game_team_mismatch'||error.message==='daily_player_team_mismatch'?400:500)
      .json({ error:error.message==='game_team_mismatch'||error.message==='daily_player_team_mismatch'?error.message:'game_day_save_failed' });
  } finally {
    client.release();
  }
});

// Read match player statistics through the authenticated Beget API.
app.get('/api/admin/games/:id/statistics', requireAuth, requireAdmin, async (req, res) => {
  const gameId=Number(req.params.id);
  if(!Number.isSafeInteger(gameId)||gameId<=0)return res.status(400).json({error:'invalid_game_id'});
  try{
    const game=await db.query('SELECT id FROM public.games WHERE id=$1',[gameId]);
    if(!game.rows.length)return res.status(404).json({error:'game_not_found'});
    const result=await db.query(`
      SELECT id,game_id,game_day_id,player_id,team_id,goals,assists,conceded,own_goals,saves,goalkeeper
      FROM public.game_player_stats
      WHERE game_id=$1
      ORDER BY player_id
    `,[gameId]);
    res.json(result.rows);
  }catch(error){
    console.error('Match statistics read failed:',error.message);
    res.status(500).json({error:'match_statistics_read_failed'});
  }
});

// Atomic match score and player-statistics save.
app.put('/api/admin/games/:id/statistics', requireAuth, requireAdmin, async (req, res) => {
  const gameId=Number(req.params.id);
  const { score_a, score_b, rows }=req.body||{};
  const integer=value=>Number.isSafeInteger(Number(value))&&Number(value)>=0;
  if(!Number.isSafeInteger(gameId)||gameId<=0||!integer(score_a)||!integer(score_b)||
     !Array.isArray(rows)||rows.length>100||
     rows.some(r=>!integer(r.player_id)||Number(r.player_id)<1||
       !integer(r.team_id)||Number(r.team_id)<1||
       ['goals','assists','conceded','own_goals','saves'].some(k=>!integer(r[k]??0))||
       (r.goalkeeper!==undefined&&typeof r.goalkeeper!=='boolean'))){
    return res.status(400).json({error:'invalid_match_statistics'});
  }
  const ids=rows.map(r=>Number(r.player_id));
  if(new Set(ids).size!==ids.length)return res.status(400).json({error:'duplicate_player_statistics'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const game=await client.query(
      'SELECT id,game_day_id,team_a_id,team_b_id FROM public.games WHERE id=$1 FOR UPDATE',[gameId]);
    if(!game.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'game_not_found'});}
    const g=game.rows[0];
    const roster=await client.query(
      'SELECT player_id,team_id,goalkeeper FROM public.game_day_players WHERE game_day_id=$1 AND team_id=ANY($2::bigint[])',
      [g.game_day_id,[g.team_a_id,g.team_b_id]]);
    const rosterByPlayer=new Map(roster.rows.map(x=>[Number(x.player_id),x]));
    for(const row of rows){
      const member=rosterByPlayer.get(Number(row.player_id));
      if(!member||Number(member.team_id)!==Number(row.team_id))
        throw new Error('player_not_in_match_roster');
    }
    const saved=[];
    for(const row of rows){
      const result=await client.query(`
        INSERT INTO public.game_player_stats
          (game_id,game_day_id,player_id,team_id,goals,assists,conceded,own_goals,saves,goalkeeper)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(game_id,player_id) DO UPDATE SET
          game_day_id=EXCLUDED.game_day_id,team_id=EXCLUDED.team_id,
          goals=EXCLUDED.goals,assists=EXCLUDED.assists,conceded=EXCLUDED.conceded,
          own_goals=EXCLUDED.own_goals,saves=EXCLUDED.saves,goalkeeper=EXCLUDED.goalkeeper
        RETURNING id,game_id,game_day_id,player_id,team_id,goals,assists,conceded,own_goals,saves,goalkeeper
      `,[gameId,g.game_day_id,Number(row.player_id),Number(row.team_id),
          Number(row.goals||0),Number(row.assists||0),Number(row.conceded||0),
          Number(row.own_goals||0),Number(row.saves||0),!!row.goalkeeper]);
      saved.push(result.rows[0]);
    }
    await client.query('UPDATE public.games SET score_a=$2,score_b=$3 WHERE id=$1',
      [gameId,Number(score_a),Number(score_b)]);
    await client.query('COMMIT');
    res.json({success:true,game_id:gameId,score_a:Number(score_a),score_b:Number(score_b),rows:saved});
  }catch(error){
    await client.query('ROLLBACK');
    console.error('Match statistics save failed:',error.message);
    res.status(error.message==='player_not_in_match_roster'?400:500)
      .json({error:error.message==='player_not_in_match_roster'?error.message:'match_statistics_save_failed'});
  }finally{client.release();}
});

app.delete('/api/admin/game-days/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'invalid_game_day_id'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const exists=await client.query('SELECT id FROM public.game_days WHERE id=$1 FOR UPDATE',[id]);
    if(!exists.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'game_day_not_found'});}
    await client.query('DELETE FROM public.game_player_stats WHERE game_day_id=$1',[id]);
    await client.query('DELETE FROM public.game_day_players WHERE game_day_id=$1',[id]);
    await client.query('DELETE FROM public.games WHERE game_day_id=$1',[id]);
    await client.query('DELETE FROM public.teams WHERE game_day_id=$1',[id]);
    await client.query('DELETE FROM public.game_days WHERE id=$1',[id]);
    await client.query('COMMIT');
    res.json({success:true,id});
  }catch(error){
    await client.query('ROLLBACK');
    console.error('Game day deletion failed:',error.message);
    res.status(500).json({error:'game_day_deletion_failed'});
  }finally{client.release();}
});

app.delete('/api/admin/players/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'invalid_player_id'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const exists=await client.query('SELECT id FROM public.players WHERE id=$1 FOR UPDATE',[id]);
    if(!exists.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'player_not_found'});}
    await client.query('DELETE FROM public.game_player_stats WHERE player_id=$1',[id]);
    await client.query('DELETE FROM public.game_day_players WHERE player_id=$1',[id]);
    await client.query('DELETE FROM public.player_effect_events WHERE player_id=$1',[id]);
    await client.query('DELETE FROM public.players WHERE id=$1',[id]);
    await client.query('COMMIT');
    res.json({success:true,id});
  }catch(error){
    await client.query('ROLLBACK');
    console.error('Player deletion failed:',error.message);
    res.status(409).json({error:'player_delete_conflict'});
  }finally{client.release();}
});

app.post('/api/admin/debuff/disable-all', requireAuth, requireAdmin, async (req,res)=>{
  const requested=Array.isArray(req.body?.players)?req.body.players:null;
  if(!requested||requested.length>1000||requested.some(item=>
    !item||!Number.isSafeInteger(Number(item.id))||Number(item.id)<=0||
    !Number.isFinite(Number(item.amount))||Number(item.amount)<0||Number(item.amount)>10
  )){
    return res.status(400).json({error:'invalid_bulk_debuff_payload'});
  }
  const ids=requested.map(item=>Number(item.id));
  if(new Set(ids).size!==ids.length){
    return res.status(400).json({error:'duplicate_player_ids'});
  }
  const amounts=requested.map(item=>Number(Number(item.amount).toFixed(2)));
  try{
    const result=await db.query(`
      UPDATE public.players AS player
      SET debuff_enabled=false,
          debuff_amount=requested.debuff_amount
      FROM unnest($1::bigint[],$2::numeric[]) AS requested(id,debuff_amount)
      WHERE player.id=requested.id
        AND player.debuff_enabled=true
        -- The owner/admin card is protected from the debuff system.
        AND player.id<>7
        AND NOT EXISTS (
          SELECT 1
          FROM public.user_profiles profile
          JOIN public.admin_users admin
            ON admin.linked_auth_user_id=profile.user_id
           AND admin.is_active=true
          WHERE profile.linked_player_id=player.id
        )
      RETURNING player.id,player.debuff_amount
    `,[ids,amounts]);
    res.setHeader('Cache-Control','no-store');
    res.json({
      success:true,
      updated_count:result.rowCount||0,
      updated_players:result.rows.map(row=>({id:Number(row.id),debuff_amount:Number(row.debuff_amount)||0}))
    });
  }catch(error){
    console.error('Bulk debuff disable failed:',error.message);
    res.status(500).json({error:'bulk_debuff_disable_failed',message:'Не удалось отключить дальнейшее начисление дебаффа.'});
  }
});

app.patch('/api/admin/players/:id/debuff', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  const {enabled,amount,cancelled_absence_dates}=req.body||{};
  if(!Number.isSafeInteger(id)||id<=0||typeof enabled!=='boolean'||
    (amount!==undefined&&(!Number.isFinite(Number(amount))||Number(amount)<0||Number(amount)>10))||
    (cancelled_absence_dates!==undefined&&(!Array.isArray(cancelled_absence_dates)||
      cancelled_absence_dates.some(x=>typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x))))) {
    return res.status(400).json({error:'invalid_debuff_update'});
  }
  try{
    const protectedPlayer=await db.query(`
      SELECT 1 FROM public.user_profiles
      WHERE user_id='888c101b-d99b-4e8c-8c68-ff0a7e61badd'::uuid
        AND linked_player_id=$1
    `,[id]);
    if(protectedPlayer.rows.length)return res.status(403).json({error:'protected_admin_player'});
    const result=await db.query(`
      UPDATE public.players SET debuff_enabled=$2,
        debuff_amount=COALESCE($3,debuff_amount),
        cancelled_absence_dates=COALESCE($4::date[],cancelled_absence_dates)
      WHERE id=$1
      RETURNING id,debuff_enabled,debuff_amount,cancelled_absence_dates
    `,[id,enabled,amount===undefined?null:Number(amount),cancelled_absence_dates??null]);
    if(!result.rows.length)return res.status(404).json({error:'player_not_found'});
    res.json(result.rows[0]);
  }catch(error){
    console.error('Player debuff update failed:',error.message, 'player_id:', id);
    res.status(500).json({error:'player_debuff_update_failed',message:'Ошибка сохранения дебаффа: '+String(error.message||'unknown database error').slice(0,240)});
  }
});

app.patch('/api/admin/teams/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  const {name,color,sort_order}=req.body||{};
  if(!Number.isSafeInteger(id)||id<=0||
    (name!==undefined&&(typeof name!=='string'||!name.trim()||name.trim().length>80))||
    (color!==undefined&&color!==null&&typeof color!=='string')||
    (sort_order!==undefined&&(!Number.isSafeInteger(Number(sort_order))||Number(sort_order)<0)))
    return res.status(400).json({error:'invalid_team_update'});
  try{
    const result=await db.query(`
      UPDATE public.teams SET name=COALESCE($2,name),
        color=CASE WHEN $3::boolean THEN $4 ELSE color END,
        sort_order=COALESCE($5,sort_order)
      WHERE id=$1
      RETURNING id,game_day_id,name,color,sort_order,created_at
    `,[id,name?.trim()??null,color!==undefined,color??null,sort_order===undefined?null:Number(sort_order)]);
    if(!result.rows.length)return res.status(404).json({error:'team_not_found'});
    res.json(result.rows[0]);
  }catch(error){
    console.error('Team update failed:',error.message);
    res.status(500).json({error:'team_update_failed'});
  }
});

app.delete('/api/admin/games/:id', requireAuth, requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'invalid_game_id'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const exists=await client.query('SELECT id FROM public.games WHERE id=$1 FOR UPDATE',[id]);
    if(!exists.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'game_not_found'});}
    const dayResult=await client.query('SELECT game_day_id FROM public.games WHERE id=$1',[id]);
    const dayId=Number(dayResult.rows[0].game_day_id);
    const clearedTotals=await getClearedMatchTotals(client,dayId,[id]);
    await client.query('DELETE FROM public.game_player_stats WHERE game_id=$1',[id]);
    const dayPlayersAdjusted=await subtractClearedMatchTotalsFromDayRoster(client,dayId,clearedTotals);
    await client.query('DELETE FROM public.games WHERE id=$1',[id]);
    await client.query('COMMIT');
    res.json({success:true,id,day_players_adjusted:dayPlayersAdjusted});
  }catch(error){
    await client.query('ROLLBACK');
    console.error('Game deletion failed:',error.message);
    res.status(500).json({error:'game_deletion_failed'});
  }finally{client.release();}
});

app.post('/api/admin/game-days/:id/sync-stats', requireAuth, requireAdmin, async (req,res)=>{
  const dayId=Number(req.params.id);
  if(!Number.isSafeInteger(dayId)||dayId<=0)return res.status(400).json({error:'invalid_game_day_id'});
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    const games=await client.query(
      'SELECT id,team_a_id,team_b_id FROM public.games WHERE game_day_id=$1 ORDER BY game_order,id',[dayId]);
    if(!games.rows.length){await client.query('ROLLBACK');return res.json({synced:false,reason:'no_games'});}
    const roster=await client.query(
      'SELECT player_id,team_id,goalkeeper FROM public.game_day_players WHERE game_day_id=$1',[dayId]);
    const stats=await client.query(
      'SELECT game_id,player_id,team_id,goals,assists,conceded,own_goals,saves,goalkeeper FROM public.game_player_stats WHERE game_day_id=$1',[dayId]);
    const rosterByTeam=new Map();
    for(const row of roster.rows){
      const teamId=Number(row.team_id);
      if(!rosterByTeam.has(teamId))rosterByTeam.set(teamId,[]);
      rosterByTeam.get(teamId).push(Number(row.player_id));
    }
    const statsByGame=new Map();
    for(const row of stats.rows){
      if(!statsByGame.has(Number(row.game_id)))statsByGame.set(Number(row.game_id),new Map());
      statsByGame.get(Number(row.game_id)).set(Number(row.player_id),row);
    }
    for(const game of games.rows){
      const expected=[...(rosterByTeam.get(Number(game.team_a_id))||[]),...(rosterByTeam.get(Number(game.team_b_id))||[])];
      const actual=statsByGame.get(Number(game.id))||new Map();
      if(expected.some(id=>!actual.has(id))){
        await client.query('ROLLBACK');
        return res.json({synced:false,reason:'incomplete_match_stats',game_id:game.id});
      }
    }
    const totals=new Map();
    for(const row of stats.rows){
      const pid=Number(row.player_id),teamId=Number(row.team_id);
      if(!totals.has(pid))totals.set(pid,{player_id:pid,team_id:teamId,goals:0,assists:0,conceded:0,own_goals:0,saves:0,goalkeeper:false});
      const total=totals.get(pid);
      if(total.team_id!==teamId){
        await client.query('ROLLBACK');
        return res.json({synced:false,reason:'player_team_conflict',player_id:pid});
      }
      for(const key of ['goals','assists','conceded','own_goals','saves'])total[key]+=Number(row[key]||0);
      total.goalkeeper=total.goalkeeper||!!row.goalkeeper;
    }
    // Refresh every roster row, not only players found in the remaining
    // match-stat rows. A player with no remaining recorded stats must be reset
    // to zero so deleted matches cannot leave stale totals behind.
    for(const member of roster.rows){
      const total=totals.get(Number(member.player_id))||{
        player_id:Number(member.player_id),team_id:Number(member.team_id),
        goals:0,assists:0,conceded:0,own_goals:0,saves:0,goalkeeper:false
      };
      await client.query(`
        UPDATE public.game_day_players SET
          team_id=$3,goals=$4,assists=$5,conceded=$6,
          own_goals=$7,saves=$8,goalkeeper=$9
        WHERE game_day_id=$1 AND player_id=$2
      `,[dayId,total.player_id,total.team_id,total.goals,total.assists,
          total.conceded,total.own_goals,total.saves,total.goalkeeper]);
    }
    await client.query('COMMIT');
    res.json({synced:true,players_synced:totals.size});
  }catch(error){
    await client.query('ROLLBACK');
    console.error('Game-day aggregate sync failed:',error.message);
    res.status(500).json({error:'game_day_aggregate_sync_failed'});
  }finally{client.release();}
});

app.get('/api/account', requireAuth, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT user_id, role, linked_player_id, created_at, updated_at
      FROM public.user_profiles
      WHERE user_id = $1
      LIMIT 1
    `, [getAccountUserId(req)]);
    res.setHeader('Cache-Control', 'no-store');
    const { player_account_user_id, ...safeUser } = req.auth;
    res.json({ user: safeUser, profile: result.rows[0] || null });
  } catch (error) {
    console.error('Account loading failed:', error.message);
    res.status(500).json({ error: 'account_loading_failed' });
  }
});


app.post('/api/account/link-requests', requireAuth, async (req, res) => {
  const playerId = Number(req.body?.player_id);
  const invitationToken = typeof req.body?.invitation_token === 'string'
    ? req.body.invitation_token.trim()
    : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : null;

  if (!Number.isSafeInteger(playerId) || playerId <= 0 ||
      invitationToken.length < 32 || invitationToken.length > 256) {
    return res.status(400).json({ error: 'valid_invitation_and_player_required' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const accountUserId = getAccountUserId(req);
    const profile = await client.query(
      'SELECT linked_player_id FROM public.user_profiles WHERE user_id = $1 FOR UPDATE',
      [accountUserId]
    );
    if (profile.rows[0]?.linked_player_id != null) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'account_already_linked' });
    }

    const player = await client.query(
      'SELECT id FROM public.players WHERE id = $1',
      [playerId]
    );
    if (!player.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'player_not_found' });
    }

    const linked = await client.query(
      'SELECT 1 FROM public.user_profiles WHERE linked_player_id = $1 FOR UPDATE',
      [playerId]
    );
    if (linked.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'player_already_linked' });
    }

    const inviteHash = hashToken(invitationToken);
    let invitationSource = 'native';
    let invite = await client.query(`
      SELECT id FROM public.account_invitation_codes
      WHERE token_hash = $1 AND revoked_at IS NULL
        AND expires_at > NOW() AND uses < max_uses
      FOR UPDATE
    `, [inviteHash]);

    // Accept any still-valid codes issued before the Beget-native rebuild.
    if (!invite.rows.length) {
      invitationSource = 'legacy';
      invite = await client.query(`
        SELECT id FROM public.invitation_tokens
        WHERE token_hash = $1 AND revoked_at IS NULL
          AND expires_at > NOW() AND uses < max_uses
        FOR UPDATE
      `, [inviteHash]);
    }
    if (!invite.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invitation_invalid_or_expired' });
    }

    const pending = await client.query(`
      SELECT 1 FROM public.player_link_requests
      WHERE status = 'pending' AND (user_id = $1 OR player_id = $2)
      LIMIT 1
    `, [accountUserId, playerId]);
    if (pending.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'request_already_pending' });
    }

    if (invitationSource === 'native') {
      await client.query(
        'UPDATE public.account_invitation_codes SET uses = uses + 1 WHERE id = $1',
        [invite.rows[0].id]
      );
    } else {
      await client.query(
        'UPDATE public.invitation_tokens SET uses = uses + 1 WHERE id = $1',
        [invite.rows[0].id]
      );
    }
    const created = await client.query(`
      INSERT INTO public.player_link_requests(user_id, player_id, status, note)
      VALUES($1, $2, 'pending', $3)
      RETURNING id, player_id, status, note, created_at
    `, [accountUserId, playerId, note]);

    await client.query('COMMIT');
    res.status(201).json(created.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Player link request failed:', error.message);
    res.status(500).json({ error: 'player_link_request_failed' });
  } finally {
    client.release();
  }
});


app.get('/api/account/stats', requireAuth, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT id, game_id, game_day_id, player_id, team_id, status,
             moderation_note, reported_score_a, reported_score_b,
             player_comment, goals, assists, own_goals, saves, conceded,
             goalkeeper, created_at
      FROM public.game_player_stat_submissions
      WHERE submitted_by = $1
      ORDER BY created_at DESC
      LIMIT 30
    `, [getAccountUserId(req)]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Participant stats loading failed:', error.message);
    res.status(500).json({ error: 'participant_stats_loading_failed' });
  }
});

function validNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

app.post('/api/account/stats', requireAuth, async (req, res) => {
  const p = req.body || {};
  const numeric = ['game_id','game_day_id','player_id','team_id','goals','assists','own_goals','saves','conceded','reported_score_a','reported_score_b'];
  if (numeric.some(key => !validNonNegativeInteger(p[key])) ||
      !Number.isSafeInteger(p.game_id) || p.game_id <= 0 ||
      !Number.isSafeInteger(p.game_day_id) || p.game_day_id <= 0 ||
      !Number.isSafeInteger(p.player_id) || p.player_id <= 0 ||
      !Number.isSafeInteger(p.team_id) || p.team_id <= 0 ||
      typeof p.goalkeeper !== 'boolean' ||
      (p.player_comment != null && (typeof p.player_comment !== 'string' || p.player_comment.length > 1000))) {
    return res.status(400).json({ error: 'invalid_stat_payload' });
  }

  const accountUserId = getAccountUserId(req);
  const canSubmitAsPlayer = req.auth.role === 'participant' ||
    (req.auth.role === 'admin' && Boolean(req.auth.player_account_user_id));
  if (!canSubmitAsPlayer ||
      String(req.auth.linked_player_id) !== String(p.player_id)) {
    return res.status(403).json({ error: 'participant_link_required' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const game = await client.query(`
      SELECT id, game_day_id, team_a_id, team_b_id
      FROM public.games WHERE id = $1 FOR SHARE
    `, [p.game_id]);
    const g = game.rows[0];
    if (!g || String(g.game_day_id) !== String(p.game_day_id) ||
        (String(g.team_a_id) !== String(p.team_id) && String(g.team_b_id) !== String(p.team_id))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'game_team_mismatch' });
    }

    const roster = await client.query(`
      SELECT 1 FROM public.game_day_players
      WHERE game_day_id = $1 AND player_id = $2 AND team_id = $3
      LIMIT 1
    `, [p.game_day_id, p.player_id, p.team_id]);
    if (!roster.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'player_not_in_game_roster' });
    }

    const existing = await client.query(`
      SELECT id, submitted_by, status FROM public.game_player_stats
      WHERE game_id = $1 AND player_id = $2
      FOR UPDATE
    `, [p.game_id, p.player_id]);
    if (existing.rows.length) {
      const old = existing.rows[0];
      if (String(old.submitted_by) !== String(accountUserId) || old.status !== 'needs_correction') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'submission_already_exists' });
      }
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'use_resubmission_endpoint', stat_id: old.id });
    }

    const inserted = await client.query(`
      INSERT INTO public.game_player_stats
        (game_id, game_day_id, player_id, team_id, goals, assists, own_goals,
         saves, conceded, goalkeeper, reported_score_a, reported_score_b,
         player_comment, submitted_by, status, moderation_note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending',NULL)
      RETURNING id, game_id, game_day_id, player_id, team_id, status, created_at
    `, [p.game_id,p.game_day_id,p.player_id,p.team_id,p.goals,p.assists,p.own_goals,
         p.saves,p.conceded,p.goalkeeper,p.reported_score_a,p.reported_score_b,
         p.player_comment || null,accountUserId]);

    await client.query('COMMIT');
    res.status(201).json(inserted.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Participant stat submission failed:', error.message);
    res.status(500).json({ error: 'participant_stat_submission_failed' });
  } finally {
    client.release();
  }
});

app.patch('/api/account/stats/:id', requireAuth, async (req, res) => {
  const statId = Number(req.params.id);
  const p = req.body || {};
  const numeric = ['game_id','goals','assists','own_goals','saves','conceded','reported_score_a','reported_score_b'];
  if (!Number.isSafeInteger(statId) || statId <= 0 ||
      numeric.some(key => !validNonNegativeInteger(p[key])) ||
      !Number.isSafeInteger(p.game_id) || p.game_id <= 0 ||
      typeof p.goalkeeper !== 'boolean' ||
      (p.player_comment != null && (typeof p.player_comment !== 'string' || p.player_comment.length > 1000))) {
    return res.status(400).json({ error: 'invalid_stat_payload' });
  }

  const accountUserId = getAccountUserId(req);
  const canSubmitAsPlayer = req.auth.role === 'participant' ||
    (req.auth.role === 'admin' && Boolean(req.auth.player_account_user_id));
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const oldResult = await client.query(
      'SELECT * FROM public.game_player_stats WHERE id = $1 FOR UPDATE',
      [statId]
    );
    const old = oldResult.rows[0];
    if (!old || String(old.submitted_by) !== String(accountUserId) ||
        old.status !== 'needs_correction') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'stat_not_eligible_for_resubmission' });
    }
    if (String(old.game_id) !== String(p.game_id) ||
        !canSubmitAsPlayer ||
        String(req.auth.linked_player_id) !== String(old.player_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'stat_resubmission_not_allowed' });
    }
    if (p.reported_score_a < 0 || p.reported_score_b < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'valid_match_score_required' });
    }
    const updated = await client.query(`
      UPDATE public.game_player_stats
      SET goals=$2, assists=$3, own_goals=$4, saves=$5, conceded=$6,
          goalkeeper=$7, reported_score_a=$8, reported_score_b=$9,
          player_comment=$10, status='pending', moderation_note=NULL
      WHERE id=$1
      RETURNING id, game_id, game_day_id, player_id, team_id, status, created_at
    `, [statId,p.goals,p.assists,p.own_goals,p.saves,p.conceded,p.goalkeeper,
         p.reported_score_a,p.reported_score_b,p.player_comment || null]);
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Participant stat resubmission failed:', error.message);
    res.status(500).json({ error: 'participant_stat_resubmission_failed' });
  } finally {
    client.release();
  }
});

app.get('/api/account/link-requests', requireAuth, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT id, player_id, status, note, review_note, reviewed_at, created_at
      FROM public.player_link_requests
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
    `, [getAccountUserId(req)]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Account link requests loading failed:', error.message);
    res.status(500).json({ error: 'link_requests_loading_failed' });
  }
});

// Завершение сессии
app.post('/api/auth/logout', async(req,res)=>{
  const token=getCookie(req,'bf_admin_session');
  if(token) await db.query('UPDATE public.admin_sessions SET revoked_at=NOW() WHERE token_hash=$1',[hashToken(token)]).catch(()=>{});
  clearSessionCookie(res);
  res.setHeader('Set-Cookie','bf_admin_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'+(COOKIE_SECURE?'; Secure':''));
  res.json({success:true});
});

// Универсальные маршруты /api/:table намеренно удалены:
// они раскрывали SELECT * из таблиц без аутентификации.
// Новые CRUD-маршруты добавляются только с явными полями
// и проверкой прав на каждую операцию.

app.listen(Number(process.env.PORT), '127.0.0.1', () => {
  console.log(`API server listening on port ${process.env.PORT}`);
});
