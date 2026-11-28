// GameDash account and friends API. Requires PostgreSQL DATABASE_URL and JWT_SECRET.
const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');

const authRouter = express.Router();
const router = express.Router();
authRouter.use(express.json({ limit: '24kb' }));
router.use(express.json({ limit: '24kb' }));
const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
  max: 10, connectionTimeoutMillis: 10000
}) : null;
const secret = process.env.JWT_SECRET;
const configured = !!(pool && secret && secret.length >= 32);
let schemaPromise;

async function schema() {
  if (!configured) throw new Error('Set DATABASE_URL and a 32+ character JWT_SECRET.');
  if (!schemaPromise) schemaPromise = pool.query(
    "CREATE TABLE IF NOT EXISTS gd_users (id BIGSERIAL PRIMARY KEY, username VARCHAR(24) NOT NULL, username_norm VARCHAR(24) NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
    "CREATE TABLE IF NOT EXISTS gd_friend_requests (id BIGSERIAL PRIMARY KEY, from_user BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, to_user BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled')), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK(from_user<>to_user));" +
    "CREATE UNIQUE INDEX IF NOT EXISTS gd_one_pending_request ON gd_friend_requests(from_user,to_user) WHERE status='pending';" +
    "CREATE TABLE IF NOT EXISTS gd_friendships (user_low BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, user_high BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(user_low,user_high), CHECK(user_low<user_high));" +
    "CREATE TABLE IF NOT EXISTS gd_blocks (blocker_id BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, blocked_id BIGINT NOT NULL REFERENCES gd_users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(blocker_id,blocked_id), CHECK(blocker_id<>blocked_id));" +
    "CREATE INDEX IF NOT EXISTS gd_requests_inbox ON gd_friend_requests(to_user,status,created_at DESC);"
  ).catch(e => { schemaPromise = null; throw e; });
  await schemaPromise;
}
const authLimit = rateLimit({ windowMs: 900000, limit: 20, standardHeaders: true, legacyHeaders: false });
const actionLimit = rateLimit({ windowMs: 3600000, limit: 60, standardHeaders: true, legacyHeaders: false });
const validName = n => typeof n === 'string' && /^[A-Za-z0-9_.-]{3,24}$/.test(n);
const tokenFor = u => jwt.sign({ sub: String(u.id) }, secret, { expiresIn: '7d', issuer: 'gamedash-api', audience: 'gamedash-app' });

async function auth(req,res,next) {
  try {
    await schema();
    const h = String(req.headers.authorization || '');
    if (!h.startsWith('Bearer ')) return res.status(401).json({error:'Sign in to use GameDash friends.'});
    const p = jwt.verify(h.slice(7),secret,{issuer:'gamedash-api',audience:'gamedash-app'});
    const q = await pool.query('SELECT id,username,created_at FROM gd_users WHERE id=$1',[p.sub]);
    if (!q.rowCount) return res.status(401).json({error:'Account not found. Sign in again.'});
    req.user=q.rows[0]; next();
  } catch(e) {
    if (e.name==='JsonWebTokenError'||e.name==='TokenExpiredError') return res.status(401).json({error:'Session expired or invalid.'});
    return res.status(503).json({error:'Account service unavailable. Check server configuration.'});
  }
}
authRouter.get('/status', async (_req,res) => {
  if (!configured) return res.status(503).json({enabled:false,error:'DATABASE_URL and JWT_SECRET are required.'});
  try { await schema(); res.json({enabled:true}); } catch(e) { res.status(503).json({enabled:false,error:'Database is not ready.'}); }
});
authRouter.post('/register',authLimit,async(req,res)=>{
  const username=String(req.body?.username||'').trim(), password=typeof req.body?.password==='string'?req.body.password:'';
  if(!validName(username)) return res.status(400).json({error:'Username must be 3–24 characters: letters, numbers, dots, underscores or hyphens.'});
  if(password.length<12||password.length>128) return res.status(400).json({error:'Password must be 12–128 characters.'});
  try {
    await schema();
    const hash=await bcrypt.hash(password,12);
    const q=await pool.query('INSERT INTO gd_users(username,username_norm,password_hash) VALUES($1,$2,$3) RETURNING id,username,created_at',[username,username.toLowerCase(),hash]);
    const u=q.rows[0]; res.status(201).json({token:tokenFor(u),user:{id:String(u.id),username:u.username,createdAt:u.created_at}});
  } catch(e) { if(e.code==='23505')return res.status(409).json({error:'That username is already taken.'}); res.status(503).json({error:'Could not create account.'}); }
});
authRouter.post('/login',authLimit,async(req,res)=>{
  const username=String(req.body?.username||'').trim(),password=typeof req.body?.password==='string'?req.body.password:'';
  if(!validName(username)||!password||password.length>128)return res.status(400).json({error:'Enter a valid username and password.'});
  try {
    await schema();
    const q=await pool.query('SELECT id,username,password_hash,created_at FROM gd_users WHERE username_norm=$1',[username.toLowerCase()]);
    const u=q.rows[0]; if(!u||!(await bcrypt.compare(password,u.password_hash)))return res.status(401).json({error:'Username or password is incorrect.'});
    res.json({token:tokenFor(u),user:{id:String(u.id),username:u.username,createdAt:u.created_at}});
  } catch(e) { res.status(503).json({error:'Could not sign in.'}); }
});
authRouter.get('/me',auth,(req,res)=>res.json({user:{id:String(req.user.id),username:req.user.username,createdAt:req.user.created_at}}));

router.get('/search',auth,actionLimit,async(req,res)=>{
  const n=String(req.query.username||'').trim();
  if(!validName(n))return res.status(400).json({error:'Enter an exact GameDash username.'});
  try {
    const q=await pool.query(
      "SELECT u.id,u.username, EXISTS(SELECT 1 FROM gd_friendships f WHERE f.user_low=LEAST($1::bigint,u.id) AND f.user_high=GREATEST($1::bigint,u.id)) AS is_friend, EXISTS(SELECT 1 FROM gd_friend_requests r WHERE r.from_user=$1 AND r.to_user=u.id AND r.status='pending') AS sent, EXISTS(SELECT 1 FROM gd_friend_requests r WHERE r.from_user=u.id AND r.to_user=$1 AND r.status='pending') AS received FROM gd_users u WHERE u.username_norm=$2 AND u.id<>$1 AND NOT EXISTS(SELECT 1 FROM gd_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1)) LIMIT 1",
      [req.user.id,n.toLowerCase()]);
    const u=q.rows[0]; res.json({user:u?{id:String(u.id),username:u.username,isFriend:u.is_friend,requestSent:u.sent,requestReceived:u.received}:null});
  } catch(e) { res.status(503).json({error:'Friend search unavailable.'}); }
});
router.post('/requests',auth,actionLimit,async(req,res)=>{
  const n=String(req.body?.username||'').trim(); if(!validName(n))return res.status(400).json({error:'Enter an exact GameDash username.'});
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    const q=await c.query('SELECT id,username FROM gd_users WHERE username_norm=$1',[n.toLowerCase()]);
    const u=q.rows[0]; if(!u||String(u.id)===String(req.user.id)){await c.query('ROLLBACK');return res.status(404).json({error:'User not found.'});}
    const block=await c.query('SELECT 1 FROM gd_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)',[req.user.id,u.id]);
    if(block.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'User not found.'});}
    const a=BigInt(req.user.id),b=BigInt(u.id),lo=a<b?a:b,hi=a<b?b:a;
    const exists=await c.query('SELECT 1 FROM gd_friendships WHERE user_low=$1 AND user_high=$2',[String(lo),String(hi)]);
    if(exists.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'Already friends.'});}
    const incoming=await c.query("SELECT id FROM gd_friend_requests WHERE from_user=$1 AND to_user=$2 AND status='pending' FOR UPDATE",[u.id,req.user.id]);
    if(incoming.rowCount){
      await c.query("UPDATE gd_friend_requests SET status='accepted',updated_at=NOW() WHERE id=$1",[incoming.rows[0].id]);
      await c.query('INSERT INTO gd_friendships(user_low,user_high) VALUES($1,$2) ON CONFLICT DO NOTHING',[String(lo),String(hi)]);
      await c.query('COMMIT');return res.json({status:'accepted',friend:{id:String(u.id),username:u.username}});
    }
    await c.query("INSERT INTO gd_friend_requests(from_user,to_user) VALUES($1,$2)",[req.user.id,u.id]);
    await c.query('COMMIT');res.status(201).json({status:'pending',friend:{id:String(u.id),username:u.username}});
  } catch(e) { await c.query('ROLLBACK').catch(()=>{}); if(e.code==='23505')return res.status(409).json({error:'Request already sent.'}); res.status(503).json({error:'Could not send request.'}); }
  finally { c.release(); }
});
router.get('/requests',auth,async(req,res)=>{
  try {
    const q=await pool.query("SELECT r.id,r.from_user,r.to_user,r.created_at,fu.username AS from_name,tu.username AS to_name FROM gd_friend_requests r JOIN gd_users fu ON fu.id=r.from_user JOIN gd_users tu ON tu.id=r.to_user WHERE (r.from_user=$1 OR r.to_user=$1) AND r.status='pending' ORDER BY r.created_at DESC LIMIT 100",[req.user.id]);
    res.json({incoming:q.rows.filter(r=>String(r.to_user)===String(req.user.id)).map(r=>({id:String(r.id),username:r.from_name,createdAt:r.created_at})),outgoing:q.rows.filter(r=>String(r.from_user)===String(req.user.id)).map(r=>({id:String(r.id),username:r.to_name,createdAt:r.created_at}))});
  } catch(e) { res.status(503).json({error:'Could not load requests.'}); }
});
router.post('/requests/:id/accept',auth,async(req,res)=>{
  if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invalid request ID.'});
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    const q=await c.query("SELECT id,from_user,to_user FROM gd_friend_requests WHERE id=$1 AND to_user=$2 AND status='pending' FOR UPDATE",[req.params.id,req.user.id]);
    if(!q.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Request not found.'});}
    const r=q.rows[0],a=BigInt(r.from_user),b=BigInt(r.to_user),lo=a<b?a:b,hi=a<b?b:a;
    const blocked=await c.query('SELECT 1 FROM gd_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)',[r.from_user,r.to_user]);
    if(blocked.rowCount){await c.query("UPDATE gd_friend_requests SET status='declined',updated_at=NOW() WHERE id=$1",[r.id]);await c.query('COMMIT');return res.status(404).json({error:'Request unavailable.'});}
    await c.query("UPDATE gd_friend_requests SET status='accepted',updated_at=NOW() WHERE id=$1",[r.id]);
    await c.query('INSERT INTO gd_friendships(user_low,user_high) VALUES($1,$2) ON CONFLICT DO NOTHING',[String(lo),String(hi)]);
    const u=await c.query('SELECT id,username FROM gd_users WHERE id=$1',[r.from_user]);
    await c.query('COMMIT');res.json({status:'accepted',friend:{id:String(u.rows[0].id),username:u.rows[0].username}});
  } catch(e) { await c.query('ROLLBACK').catch(()=>{});res.status(503).json({error:'Could not accept request.'}); }
  finally { c.release(); }
});
router.post('/requests/:id/decline',auth,async(req,res)=>{
  if(!/^\d+$/.test(req.params.id))return res.status(400).json({error:'Invalid request ID.'});
  try {const q=await pool.query("UPDATE gd_friend_requests SET status='declined',updated_at=NOW() WHERE id=$1 AND to_user=$2 AND status='pending' RETURNING id",[req.params.id,req.user.id]);res.status(q.rowCount?200:404).json(q.rowCount?{status:'declined'}:{error:'Request not found.'});}
  catch(e){res.status(503).json({error:'Could not decline request.'});}
});
router.get('/',auth,async(req,res)=>{
  try {const q=await pool.query("SELECT u.id,u.username,f.created_at FROM gd_friendships f JOIN gd_users u ON u.id=CASE WHEN f.user_low=$1 THEN f.user_high ELSE f.user_low END WHERE f.user_low=$1 OR f.user_high=$1 ORDER BY u.username_norm LIMIT 500",[req.user.id]);res.json({friends:q.rows.map(u=>({id:String(u.id),username:u.username,friendsSince:u.created_at}))});}
  catch(e){res.status(503).json({error:'Could not load friends.'});}
});
router.delete('/:userId',auth,async(req,res)=>{
  if(!/^\d+$/.test(req.params.userId)||req.params.userId===String(req.user.id))return res.status(400).json({error:'Invalid friend ID.'});
  const a=BigInt(req.user.id),b=BigInt(req.params.userId),lo=a<b?a:b,hi=a<b?b:a;
  try{const q=await pool.query('DELETE FROM gd_friendships WHERE user_low=$1 AND user_high=$2 RETURNING user_low',[String(lo),String(hi)]);res.status(q.rowCount?200:404).json(q.rowCount?{removed:true}:{error:'Friend not found.'});}
  catch(e){res.status(503).json({error:'Could not remove friend.'});}
});
router.post('/:userId/block',auth,async(req,res)=>{
  if(!/^\d+$/.test(req.params.userId)||req.params.userId===String(req.user.id))return res.status(400).json({error:'Invalid user ID.'});
  const c=await pool.connect(),a=BigInt(req.user.id),b=BigInt(req.params.userId),lo=a<b?a:b,hi=a<b?b:a;
  try{
    await c.query('BEGIN');
    const exists=await c.query('SELECT id FROM gd_users WHERE id=$1',[req.params.userId]);
    if(!exists.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'User not found.'});}
    await c.query('INSERT INTO gd_blocks(blocker_id,blocked_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.user.id,req.params.userId]);
    await c.query('DELETE FROM gd_friendships WHERE user_low=$1 AND user_high=$2',[String(lo),String(hi)]);
    await c.query("UPDATE gd_friend_requests SET status='declined',updated_at=NOW() WHERE status='pending' AND ((from_user=$1 AND to_user=$2) OR (from_user=$2 AND to_user=$1))",[req.user.id,req.params.userId]);
    await c.query('COMMIT');res.json({blocked:true});
  }catch(e){await c.query('ROLLBACK').catch(()=>{});res.status(503).json({error:'Could not block user.'});}
  finally{c.release();}
});
router.delete('/blocks/:userId',auth,async(req,res)=>{
  if(!/^\d+$/.test(req.params.userId))return res.status(400).json({error:'Invalid user ID.'});
  try{const q=await pool.query('DELETE FROM gd_blocks WHERE blocker_id=$1 AND blocked_id=$2 RETURNING blocked_id',[req.user.id,req.params.userId]);res.status(q.rowCount?200:404).json(q.rowCount?{unblocked:true}:{error:'Block not found.'});}
  catch(e){res.status(503).json({error:'Could not unblock user.'});}
});

module.exports = { router, authRouter, configured };
