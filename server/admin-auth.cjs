'use strict';
const crypto = require('crypto');

const COOKIE = 'bf_admin_session';
const DAYS = 14;
const attempts = new Map();

function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function codeHash(code) {
  const pepper = process.env.ADMIN_CODE_PEPPER || process.env.ADMIN_SESSION_SECRET;
  if (!pepper || pepper.length < 32) throw new Error('ADMIN_CODE_PEPPER must contain at least 32 characters');
  return crypto.createHmac('sha256', pepper).update(code).digest('hex');
}
function cookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
function setCookie(res, token) {
  res.setHeader('Set-Cookie', COOKIE + '=' + encodeURIComponent(token) +
    '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + (DAYS * 86400) +
    (process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''));
}
function clearCookie(res) {
  res.setHeader('Set-Cookie', COOKIE + '=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' +
    (process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''));
}
function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, hash) {
  if (!salt || !hash) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}
function registerAdminAuth(app, db) {
  app.post('/api/admin-auth/login', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = req.body?.password;
    if (!email || typeof password !== 'string' || password.length < 12 || password.length > 1024)
      return res.status(400).json({ error: 'invalid_credentials', message: 'Проверь email и пароль (не менее 12 символов).' });
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (attempts.get(ip) || []).filter(t => t > now - 15 * 60 * 1000);
    if (recent.length >= 8) return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуй позже.' });
    recent.push(now); attempts.set(ip, recent);
    try {
      const q = await db.query('SELECT id,email,password_salt,password_hash FROM public.admin_users WHERE lower(email)=lower($1) AND is_active=true LIMIT 1', [email]);
      const user = q.rows[0];
      if (!user || !verifyPassword(password, user.password_salt, user.password_hash))
        return res.status(401).json({ error: 'invalid_credentials', message: 'Неверный email или пароль.' });
      attempts.delete(ip);
      const old = cookie(req, COOKIE);
      if (old) await db.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [sha(old)]);
      const token = crypto.randomBytes(32).toString('hex');
      const sessionId = crypto.randomUUID();
      await db.query('INSERT INTO public.admin_sessions(admin_user_id,token_hash,expires_at) VALUES($1,$2,now()+interval \'14 days\')', [user.id, sha(token)]);
      setCookie(res, token);
      const code = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
      const pepperHash = codeHash(code);
      await db.query('DELETE FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2', [user.id, sessionId]);
      await db.query('INSERT INTO public.admin_login_codes(admin_user_id,session_id,code_hash,expires_at) VALUES($1,$2,$3,now()+interval \'5 minutes\')', [user.id, sessionId, pepperHash]);
      // Session ID is bound to the session row via the cookie's hashed token.
      await db.query('UPDATE public.admin_sessions SET id=$2 WHERE token_hash=$1', [sha(token), sessionId]);
      const provider = String(process.env.ADMIN_EMAIL_PROVIDER || 'rusender').toLowerCase();
      const tokenKey = process.env.RUSENDER_API_TOKEN;
      const keyId = String(process.env.RUSENDER_KEY_ID || '');
      const from = process.env.RUSENDER_FROM_EMAIL || 'no-reply@tvoi-bf.ru';
      const to = process.env.ADMIN_EMAIL || user.email;
      let sent = false;
      if (provider === 'rusender' && tokenKey) {
        const mail = {to:{email:to},from:{email:from,name:process.env.RUSENDER_FROM_NAME||'Budnichny Football'},subject:'Код входа в админку — Будничный футбол',text:'Код входа: '+code+'. Действует 5 минут.'};
        const isNewToken = tokenKey.startsWith('rs_ck_v1_');
        const endpoint = isNewToken
          ? (/^\d+$/.test(keyId) ? 'https://api.rusender.ru/api/v1/external-mails/send/' + keyId : null)
          : 'https://api.rusender.ru/api/v1/external-mails/send';
        if (endpoint) {
          const headers = {'Content-Type':'application/json',Accept:'application/json'};
          if (isNewToken) headers.Authorization = 'Bearer ' + tokenKey;
          else headers['X-Api-Key'] = tokenKey;
          const response = await fetch(endpoint, {
            method:'POST', headers, signal:AbortSignal.timeout(15000),
            body:JSON.stringify({idempotencyKey:'bf-admin-login-'+sessionId,mail})
          });
          const responseText = await response.text();
          sent = response.ok;
          if (!sent) console.error('RuSender rejected admin code email:', response.status, responseText.slice(0,1000));
        } else {
          console.error('RuSender configuration invalid: new API token requires numeric RUSENDER_KEY_ID');
        }
      }
      if (!sent) {
        await db.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE id=$1', [sessionId]);
        clearCookie(res);
        return res.status(503).json({error:'email_delivery_failed',message:'Не удалось отправить код подтверждения.'});
      }
      return res.json({success:true,stage:'code',expires_in:300,user:{id:user.id,email:user.email}});
    } catch (e) {
      console.error('New admin login failed:', e.message);
      return res.status(503).json({error:'admin_auth_unavailable',message:'Сервис входа временно недоступен.'});
    }
  });

  async function current(req) {
    const token = cookie(req, COOKIE);
    if (!token || token.length > 200) return null;
    const q = await db.query(`SELECT u.id,u.email,s.id AS session_id
      FROM public.admin_sessions s JOIN public.admin_users u ON u.id=s.admin_user_id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=true LIMIT 1`, [sha(token)]);
    if (!q.rows[0]) return null;
    await db.query('UPDATE public.admin_sessions SET last_seen_at=now() WHERE token_hash=$1', [sha(token)]);
    return q.rows[0];
  }

  app.post('/api/admin-auth/verify', async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    try {
      const user = await current(req);
      const code = String(req.body?.code || '');
      if (!user) return res.status(401).json({error:'session_expired'});
      if (!/^\d{6}$/.test(code)) return res.status(400).json({error:'invalid_code'});
      const q = await db.query('SELECT id,code_hash,expires_at,attempts,verified_at FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2 ORDER BY created_at DESC LIMIT 1', [user.id,user.session_id]);
      const row=q.rows[0];
      if (!row || row.verified_at || new Date(row.expires_at)<=new Date() || row.attempts>=5)
        return res.status(400).json({error:'code_expired',message:'Код истёк. Войди заново.'});
      if (row.code_hash !== codeHash(code)) {
        await db.query('UPDATE public.admin_login_codes SET attempts=attempts+1 WHERE id=$1',[row.id]);
        return res.status(400).json({error:'invalid_code',message:'Неверный код.'});
      }
      await db.query('UPDATE public.admin_login_codes SET verified_at=now() WHERE id=$1',[row.id]);
      return res.json({success:true,verified:true});
    } catch(e) { console.error('Admin code verification failed:',e.message); return res.status(500).json({error:'verification_failed'}); }
  });

  app.get('/api/admin-auth/session', async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    try {
      const user=await current(req);
      if(!user) return res.json({authenticated:false,verified:false});
      const v=await db.query('SELECT 1 FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2 AND verified_at>now()-interval \'15 minutes\' ORDER BY verified_at DESC LIMIT 1',[user.id,user.session_id]);
      return res.json({authenticated:true,verified:v.rows.length>0,user:{id:user.id,email:user.email}});
    } catch(e) { return res.status(500).json({error:'session_check_failed'}); }
  });
  app.post('/api/admin-auth/logout', async(req,res)=>{
    try { const token=cookie(req,COOKIE); if(token) await db.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE token_hash=$1',[sha(token)]); clearCookie(res); return res.json({success:true}); }
    catch(e){ return res.status(500).json({error:'logout_failed'}); }
  });
  app.use('/api/admin', async(req,res,next)=>{
    try {
      const user=await current(req);
      if(!user) return res.status(401).json({error:'admin_auth_required'});
      const v=await db.query('SELECT 1 FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2 AND verified_at>now()-interval \'15 minutes\' ORDER BY verified_at DESC LIMIT 1',[user.id,user.session_id]);
      if(!v.rows.length) return res.status(403).json({error:'admin_verification_required'});
      req.adminAuth=user; next();
    } catch(e){ return res.status(500).json({error:'admin_auth_check_failed'}); }
  });
}
module.exports = { registerAdminAuth, makePassword };
