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

function base32Encode(buffer) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits=0,value=0,out='';
  for(const byte of buffer){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>>(bits-5))&31];bits-=5;}}
  if(bits)out+=alphabet[(value<<(5-bits))&31];
  return out;
}
function base32Decode(input) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits=0,value=0;const out=[];
  for(const ch of String(input).toUpperCase().replace(/=+$/,'').replace(/\\s/g,'')){const n=alphabet.indexOf(ch);if(n<0)throw new Error('Invalid base32 secret');value=(value<<5)|n;bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8;}}
  return Buffer.from(out);
}
function totp(secret, time=Date.now()) {
  const counter=Math.floor(time/30000);const msg=Buffer.alloc(8);msg.writeBigUInt64BE(BigInt(counter));
  const h=crypto.createHmac('sha1',base32Decode(secret)).update(msg).digest();const o=h[h.length-1]&15;
  const n=(h.readUInt32BE(o)&0x7fffffff)%1000000;return String(n).padStart(6,'0');
}
function verifyTotp(secret, code) {
  if(!/^\\d{6}$/.test(String(code)))return false;
  const now=Date.now();for(let w=-1;w<=1;w++){if(crypto.timingSafeEqual(Buffer.from(totp(secret,now+w*30000)),Buffer.from(String(code))))return true;}return false;
}
function encryptionKey() {
  const value=process.env.ADMIN_TOTP_ENCRYPTION_KEY||'';
  if(!/^[a-f0-9]{64}$/i.test(value))throw new Error('ADMIN_TOTP_ENCRYPTION_KEY must be 32-byte hex');
  return Buffer.from(value,'hex');
}
function encryptSecret(value) {
  const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',encryptionKey(),iv);
  const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv.toString('hex'),cipher.getAuthTag().toString('hex'),data.toString('hex')].join(':');
}
function decryptSecret(value) {
  const [iv,tag,data]=String(value||'').split(':');if(!iv||!tag||!data)throw new Error('Invalid encrypted TOTP secret');
  const decipher=crypto.createDecipheriv('aes-256-gcm',encryptionKey(),Buffer.from(iv,'hex'));decipher.setAuthTag(Buffer.from(tag,'hex'));
  return Buffer.concat([decipher.update(Buffer.from(data,'hex')),decipher.final()]).toString('utf8');
}

function registerAdminAuth(app, db) {

  app.post('/api/admin-auth/login', async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    const email=String(req.body?.email||req.body?.username||'').trim().toLowerCase(), password=req.body?.password;
    if(!email||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof password!=='string'||password.length<8||password.length>1024)
      return res.status(400).json({error:'invalid_credentials',message:'Проверь почту и пароль (не менее 8 символов).'});
    const ip=req.ip||req.socket.remoteAddress||'unknown', now=Date.now();
    const recent=(attempts.get(ip)||[]).filter(t=>t>now-15*60*1000);
    if(recent.length>=8)return res.status(429).json({error:'rate_limited',message:'Слишком много попыток. Попробуй позже.'});
    recent.push(now);attempts.set(ip,recent);
    try{
      const q=await db.query('SELECT id,email,password_salt,password_hash FROM public.admin_users WHERE lower(email)=lower($1) AND is_active=true LIMIT 1',[email]);
      const user=q.rows[0];
      if(!user||!verifyPassword(password,user.password_salt,user.password_hash))return res.status(401).json({error:'invalid_credentials',message:'Неверный логин или пароль.'});
      attempts.delete(ip);
      const old=cookie(req,COOKIE);if(old)await db.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL',[sha(old)]);
      const token=crypto.randomBytes(32).toString('hex'), sessionId=crypto.randomUUID();
      await db.query('INSERT INTO public.admin_sessions(id,admin_user_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval \'14 days\')',[sessionId,user.id,sha(token)]);
      setCookie(res,token);
      await db.query('DELETE FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2',[user.id,sessionId]);
      await db.query('INSERT INTO public.admin_login_codes(admin_user_id,session_id,code_hash,expires_at,verified_at) VALUES($1,$2,$3,now()+interval \'14 days\',now())',[user.id,sessionId,sha(crypto.randomBytes(32).toString('hex'))]);
      return res.json({success:true,verified:true,user:{id:user.id,username:user.email,email:user.email}});
    }catch(e){console.error('Admin password login failed:',e.message);clearCookie(res);return res.status(503).json({error:'admin_auth_unavailable',message:'Сервис входа временно недоступен.'});}
  });

  async function current(req) {
    const token = cookie(req, COOKIE);
    if (!token || token.length > 200) return null;
    const q = await db.query(`SELECT u.id,u.email AS username,s.id AS session_id
      FROM public.admin_sessions s JOIN public.admin_users u ON u.id=s.admin_user_id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=true LIMIT 1`, [sha(token)]);
    if (!q.rows[0]) return null;
    await db.query('UPDATE public.admin_sessions SET last_seen_at=now() WHERE token_hash=$1', [sha(token)]);
    return q.rows[0];
  }


  app.post('/api/admin-auth/verify',async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    try{
      const user=await current(req), code=String(req.body?.code||'').trim();
      if(!user)return res.status(401).json({error:'session_expired',message:'Сессия истекла. Войди заново.'});
      if(!(/^\\d{6}$/.test(code)||/^[A-Fa-f0-9]{10}$/.test(code)))return res.status(400).json({error:'invalid_code',message:'Введи код из приложения или резервный код.'});
      const q=await db.query('SELECT id,totp_secret_enc,totp_pending_secret_enc,backup_codes FROM public.admin_users WHERE id=$1 AND is_active=true',[user.id]);
      const admin=q.rows[0];if(!admin)return res.status(401).json({error:'admin_missing'});
      const isSetup=!admin.totp_secret_enc;
      const encrypted=isSetup?admin.totp_pending_secret_enc:admin.totp_secret_enc;
      if(!encrypted)return res.status(409).json({error:'totp_setup_required',message:'Нужно настроить приложение-аутентификатор.'});
      const secret=decryptSecret(encrypted);
      let backupCodes=null;
      if(!verifyTotp(secret,code)){
        const hashes=Array.isArray(admin.backup_codes)?admin.backup_codes:[];
        const hashed=sha(code);
        if(!hashes.includes(hashed))return res.status(400).json({error:'invalid_code',message:'Неверный код. Проверь время на телефоне.'});
        await db.query('UPDATE public.admin_users SET backup_codes=$2::jsonb WHERE id=$1',[user.id,JSON.stringify(hashes.filter(x=>x!==hashed))]);
      }
      if(isSetup){
        const generated=Array.from({length:10},()=>crypto.randomBytes(5).toString('hex').toUpperCase());
        backupCodes=generated;
        await db.query('UPDATE public.admin_users SET totp_secret_enc=totp_pending_secret_enc,totp_pending_secret_enc=NULL,backup_codes=$2::jsonb,password_changed_at=COALESCE(password_changed_at,now()) WHERE id=$1',[user.id,JSON.stringify(generated.map(sha))]);
      }
      await db.query('UPDATE public.admin_login_codes SET verified_at=now() WHERE admin_user_id=$1 AND session_id=$2',[user.id,user.session_id]);
      return res.json({success:true,verified:true,backup_codes:backupCodes});
    }catch(e){console.error('Admin authenticator verification failed:',e.message);return res.status(500).json({error:'verification_failed',message:'Не удалось проверить код аутентификатора.'});}
  });

  app.get('/api/admin-auth/session', async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    try {
      const user=await current(req);
      if(!user) return res.json({authenticated:false,verified:false});
      const v=await db.query('SELECT 1 FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2 AND verified_at>now()-interval \'14 days\' ORDER BY verified_at DESC LIMIT 1',[user.id,user.session_id]);
      const playerAccount = await db.query(`
        SELECT linked.email AS player_email,
               COALESCE(
                 array_agg(DISTINCT identity.provider)
                   FILTER (WHERE identity.provider IS NOT NULL),
                 ARRAY[]::text[]
               ) AS providers
        FROM public.admin_users admin
        LEFT JOIN auth.users linked ON linked.id=admin.linked_auth_user_id
        LEFT JOIN auth.identities identity ON identity.user_id=linked.id
        WHERE admin.id=$1
        GROUP BY linked.email
      `,[user.id]);
      const playerIdentity = playerAccount.rows[0] || {};
      return res.json({
        authenticated:true,
        verified:v.rows.length>0,
        user:{
          id:user.id,
          username:playerIdentity.player_email || user.username,
          email:user.username,
          providers:playerIdentity.providers || []
        }
      });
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
      const v=await db.query('SELECT 1 FROM public.admin_login_codes WHERE admin_user_id=$1 AND session_id=$2 AND verified_at>now()-interval \'14 days\' ORDER BY verified_at DESC LIMIT 1',[user.id,user.session_id]);
      if(!v.rows.length) return res.status(403).json({error:'admin_verification_required'});
      req.adminAuth=user; next();
    } catch(e){ return res.status(500).json({error:'admin_auth_check_failed'}); }
  });
}
module.exports = { registerAdminAuth, makePassword };
