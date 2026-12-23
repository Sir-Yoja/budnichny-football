require('dotenv').config({ path: __dirname + '/.env' });

const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const crypto = require('crypto');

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

// Разрешаем браузерные запросы только с явно заданных адресов.
// Для запросов с того же домена CORS не требуется.
const allowedOrigins = (process.env.APP_ORIGINS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type']
}));
app.use(express.json({ limit: '1mb' }));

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

async function loadSessionUser(token) {
  if (!token || token.length > 200) return null;
  const tokenHash = hashToken(token);
  const result = await db.query(`
    SELECT
      u.id AS user_id,
      u.email,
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
    GROUP BY u.id, u.email, up.role, up.linked_player_id
    LIMIT 1
  `, [tokenHash]);
  if (!result.rows.length) return null;
  await db.query(
    'UPDATE public.app_sessions SET last_seen_at = NOW() WHERE token_hash = $1',
    [tokenHash]
  );
  return result.rows[0];
}

async function requireAuth(req, res, next) {
  try {
    const token = getCookie(req, COOKIE_NAME);
    const user = await loadSessionUser(token);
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
app.get('/api/auth/session', async (req, res) => {
  try {
    const token = getCookie(req, COOKIE_NAME);
    const user = await loadSessionUser(token);

    if (!user) {
      if (token) clearSessionCookie(res);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ authenticated: false });
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      authenticated: true,
      user: result.rows[0]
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
      db.query(`SELECT id, game_date, game_time, place, notes, created_at,
                       image_url, image_path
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


/**
 * Минимальный account API. Данные профиля и заявок доступны только
 * владельцу сессии; административные поля и чужие записи не раскрываются.
 */
app.get('/api/account', requireAuth, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT user_id, role, linked_player_id, created_at, updated_at
      FROM public.user_profiles
      WHERE user_id = $1
      LIMIT 1
    `, [req.auth.user_id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ user: req.auth, profile: result.rows[0] || null });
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

    const profile = await client.query(
      'SELECT linked_player_id FROM public.user_profiles WHERE user_id = $1 FOR UPDATE',
      [req.auth.user_id]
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
    const invite = await client.query(`
      SELECT id FROM public.invitation_tokens
      WHERE token_hash = $1 AND revoked_at IS NULL
        AND expires_at > NOW() AND uses < max_uses
      FOR UPDATE
    `, [inviteHash]);
    if (!invite.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invitation_invalid_or_expired' });
    }

    const pending = await client.query(`
      SELECT 1 FROM public.player_link_requests
      WHERE status = 'pending' AND (user_id = $1 OR player_id = $2)
      LIMIT 1
    `, [req.auth.user_id, playerId]);
    if (pending.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'request_already_pending' });
    }

    await client.query(
      'UPDATE public.invitation_tokens SET uses = uses + 1 WHERE id = $1',
      [invite.rows[0].id]
    );
    const created = await client.query(`
      INSERT INTO public.player_link_requests(user_id, player_id, status, note)
      VALUES($1, $2, 'pending', $3)
      RETURNING id, player_id, status, note, created_at
    `, [req.auth.user_id, playerId, note]);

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
    `, [req.auth.user_id]);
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

  if (req.auth.role !== 'participant' ||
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
      if (String(old.submitted_by) !== String(req.auth.user_id) || old.status !== 'needs_correction') {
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
         p.player_comment || null,req.auth.user_id]);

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

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const oldResult = await client.query(
      'SELECT * FROM public.game_player_stats WHERE id = $1 FOR UPDATE',
      [statId]
    );
    const old = oldResult.rows[0];
    if (!old || String(old.submitted_by) !== String(req.auth.user_id) ||
        old.status !== 'needs_correction') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'stat_not_eligible_for_resubmission' });
    }
    if (String(old.game_id) !== String(p.game_id) ||
        req.auth.role !== 'participant' ||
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
    `, [req.auth.user_id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result.rows);
  } catch (error) {
    console.error('Account link requests loading failed:', error.message);
    res.status(500).json({ error: 'link_requests_loading_failed' });
  }
});

// Завершение сессии
app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = getCookie(req, COOKIE_NAME);

    if (token && token.length <= 200) {
      await db.query(
        `UPDATE public.app_sessions
         SET revoked_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(token)]
      );
    }

    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    console.error('Logout failed:', error.message);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// Универсальные маршруты /api/:table намеренно удалены:
// они раскрывали SELECT * из таблиц без аутентификации.
// Новые CRUD-маршруты добавляются только с явными полями
// и проверкой прав на каждую операцию.

app.listen(Number(process.env.PORT), '127.0.0.1', () => {
  console.log(`API server listening on port ${process.env.PORT}`);
});
