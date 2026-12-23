#!/usr/bin/env node
'use strict';
require('dotenv').config({path:__dirname+'/.env'});
const {Pool}=require('pg');
const readline=require('readline');
const crypto=require('crypto');
const db=new Pool({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD});
const rl=readline.createInterface({input:process.stdin,output:process.stdout});
function ask(q){return new Promise(resolve=>rl.question(q,resolve));}
(async()=>{
 try{
  const email=(process.env.ADMIN_LOGIN_EMAIL||process.env.ADMIN_EMAIL||process.env.ADMIN_LOGIN_USERNAME||'').trim().toLowerCase();
  if(!email||!/^\\S+@\\S+\\.\\S+$/.test(email)) throw new Error('Set a valid ADMIN_LOGIN_EMAIL in server/.env first');
  const password=await ask('New administrator password (minimum 12 characters): ');
  if(password.length<12) throw new Error('Password must contain at least 12 characters');
  const salt=crypto.randomBytes(16).toString('hex');
  const hash=crypto.scryptSync(password,salt,64).toString('hex');
  await db.query(`INSERT INTO public.admin_users(email,username,password_salt,password_hash)
   VALUES($1,$1,$2,$3) ON CONFLICT(email) DO UPDATE SET username=EXCLUDED.username,password_salt=EXCLUDED.password_salt,
   password_hash=EXCLUDED.password_hash,updated_at=now(),password_changed_at=now(),is_active=true`,[email,salt,hash]);
  await db.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE admin_user_id=(SELECT id FROM public.admin_users WHERE email=$1)',[email]);
  console.log('Administrator credentials saved locally for '+email);
 }catch(e){console.error(e.message);process.exitCode=1;}finally{rl.close();await db.end();}
})();
