// GameDash multi-platform authentication and data proxy.
// Keep all provider secrets on this server. Never ship them in the mobile app.
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(cors({ origin: process.env.APP_ORIGIN || '*' }));
app.use(express.json());
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const STEAM_API_KEY = process.env.STEAM_API_KEY;
const MICROSOFT_CLIENT_ID = process.env.MICROSOFT_CLIENT_ID;
const MICROSOFT_CLIENT_SECRET = process.env.MICROSOFT_CLIENT_SECRET;
const MICROSOFT_REDIRECT_URI = process.env.MICROSOFT_REDIRECT_URI || `${BASE_URL}/auth/xbox/callback`;
const SESSION_SECRET = process.env.SESSION_SECRET;
const APP_INVITE_CODE = process.env.APP_INVITE_CODE || '';
function inviteRequired(req, res, next) {
  if (!APP_INVITE_CODE) return next();
  const supplied = String(req.query.inviteCode || '');
  const a = Buffer.from(APP_INVITE_CODE); const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).send('This GameDash server is invite-only. Ask the owner for an invite code.');
  next();
}
const STEAM_OPENID = 'https://steamcommunity.com/openid/login';
const pending = new Map();
const sessions = new Map(); // Replace with a persistent encrypted session store before public deployment.

function randomId() { return crypto.randomBytes(24).toString('hex'); }
function signSession(session) {
  if (!SESSION_SECRET) throw new Error('SESSION_SECRET is not configured.');
  const payload = Buffer.from(JSON.stringify({ ...session, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function readSession(token) {
  if (!SESSION_SECRET || !token) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest();
  let supplied;
  try { supplied = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}
function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const auth = readSession(token);
  const record = auth && sessions.get(auth.sid);
  if (!auth || !record) return res.status(401).json({ error: 'Sign-in expired. Please reconnect your account.' });
  req.auth = auth; req.account = record;
  next();
}
function appRedirect(returnScheme, token, error, provider) {
  const scheme = /^[a-z][a-z0-9+.-]*$/i.test(returnScheme || '') ? returnScheme : 'gamedash';
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  if (error) params.set('error', error);
  if (provider) params.set('provider', provider);
  return `${scheme}://auth?${params.toString()}`;
}
function createAppSession(provider, userId, details = {}) {
  const sid = randomId();
  sessions.set(sid, { provider, userId, ...details, createdAt: Date.now() });
  return signSession({ sid, provider, userId });
}
async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error_description || body?.Message || body?.message || `Provider returned ${response.status}`);
  return body;
}

// Steam OpenID: Steam handles the password screen; GameDash only receives a verified SteamID.
app.get('/auth/steam', inviteRequired, (req, res) => {
  if (!BASE_URL) return res.status(503).send('Set BASE_URL to your deployed HTTPS backend URL.');
  const state = randomId();
  const returnScheme = req.query.returnScheme || 'gamedash';
  const returnTo = `${BASE_URL}/auth/steam/callback?state=${state}&returnScheme=${encodeURIComponent(returnScheme)}`;
  pending.set(state, { provider: 'steam', returnScheme, createdAt: Date.now() });
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': BASE_URL,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
  });
  res.redirect(`https://steamcommunity.com/openid/login?${params.toString()}`);
});

app.get('/auth/steam/callback', async (req, res) => {
  const state = String(req.query.state || '');
  const attempt = pending.get(state); pending.delete(state);
  if (!attempt || Date.now() - attempt.createdAt > 10 * 60 * 1000) return res.redirect(appRedirect(req.query.returnScheme, null, 'steam_signin_expired'));
  try {
    const claimed = String(req.query['openid.claimed_id'] || '');
    const match = claimed.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);
    if (!match || req.query['openid.mode'] !== 'id_res') throw new Error('Steam identity was not valid.');
    const verify = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) if (key.startsWith('openid.')) verify.set(key, String(value));
    verify.set('openid.mode', 'check_authentication');
    const verification = await fetch(STEAM_OPENID, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: verify });
    const text = await verification.text();
    if (!verification.ok || !/is_valid:true/i.test(text)) throw new Error('Steam could not verify this sign-in.');
    const steamId = match[1];
    const token = createAppSession('Steam', steamId, { steamId });
    res.redirect(appRedirect(attempt.returnScheme, token, null, 'steam'));
  } catch (error) {
    console.error('Steam sign-in failed:', error.message);
    res.redirect(appRedirect(attempt.returnScheme, null, 'steam_signin_failed'));
  }
});

// Microsoft OAuth -> Xbox User Token -> XSTS token.
app.get('/auth/xbox', inviteRequired, (req, res) => {
  if (!BASE_URL || !MICROSOFT_CLIENT_ID || !MICROSOFT_CLIENT_SECRET) return res.status(503).send('Xbox sign-in needs MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, BASE_URL and MICROSOFT_REDIRECT_URI.');
  const state = randomId();
  const returnScheme = req.query.returnScheme || 'gamedash';
  pending.set(state, { provider: 'xbox', returnScheme, createdAt: Date.now() });
  const params = new URLSearchParams({ client_id: MICROSOFT_CLIENT_ID, response_type: 'code', redirect_uri: MICROSOFT_REDIRECT_URI, response_mode: 'query', scope: 'xboxlive.signin xboxlive.offline_access', state });
  res.redirect(`https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?${params.toString()}`);
});

app.get('/auth/xbox/callback', async (req, res) => {
  const state = String(req.query.state || '');
  const attempt = pending.get(state); pending.delete(state);
  if (!attempt || Date.now() - attempt.createdAt > 10 * 60 * 1000) return res.redirect(appRedirect(req.query.returnScheme, null, 'xbox_signin_expired'));
  if (req.query.error || !req.query.code) return res.redirect(appRedirect(attempt.returnScheme, null, 'xbox_signin_cancelled'));
  try {
    const form = new URLSearchParams({ client_id: MICROSOFT_CLIENT_ID, client_secret: MICROSOFT_CLIENT_SECRET, grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: MICROSOFT_REDIRECT_URI, scope: 'xboxlive.signin xboxlive.offline_access' });
    const microsoft = await fetchJson('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    const userToken = await fetchJson('https://user.auth.xboxlive.com/user/authenticate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
      body: JSON.stringify({ RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT', Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${microsoft.access_token}` } }),
    });
    const uhs = userToken?.DisplayClaims?.xui?.[0]?.uhs;
    if (!userToken.Token || !uhs) throw new Error('Microsoft account does not have an accessible Xbox identity.');
    const xsts = await fetchJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
      body: JSON.stringify({ Properties: { SandboxId: 'RETAIL', UserTokens: [userToken.Token] }, RelyingParty: 'http://xboxlive.com', TokenType: 'JWT' }),
    });
    const claims = xsts?.DisplayClaims?.xui?.[0];
    const xuid = claims?.xid;
    if (!xsts.Token || !xuid) throw new Error('Xbox did not return a usable player identity.');
    const token = createAppSession('Xbox', String(xuid), { xuid: String(xuid), xstsToken: xsts.Token, userHash: claims.uhs, refreshToken: microsoft.refresh_token || null, microsoftExpiresAt: Date.now() + (Number(microsoft.expires_in || 3600) * 1000) });
    res.redirect(appRedirect(attempt.returnScheme, token, null, 'xbox'));
  } catch (error) {
    console.error('Xbox sign-in failed:', error.message);
    res.redirect(appRedirect(attempt.returnScheme, null, 'xbox_signin_failed'));
  }
});

async function steamApi(path, params) {
  if (!STEAM_API_KEY) throw new Error('Steam API is not configured on the server.');
  const url = new URL(`https://api.steampowered.com/${path}`);
  for (const [key, value] of Object.entries({ key: STEAM_API_KEY, ...params })) url.searchParams.set(key, String(value));
  return fetchJson(url);
}
async function steamDashboard(steamId) {
  const [summary, owned] = await Promise.all([
    steamApi('ISteamUser/GetPlayerSummaries/v2/', { steamids: steamId }),
    steamApi('IPlayerService/GetOwnedGames/v1/', { steamid: steamId, include_appinfo: 1, include_played_free_games: 1 }),
  ]);
  const profile = summary?.response?.players?.[0] || null;
  if (!profile) throw new Error('Steam profile is unavailable or private.');
  const games = owned?.response?.games || [];
  let unlocked = 0, total = 0, supportedGames = 0;
  for (let i = 0; i < games.length; i += 8) {
    const batch = games.slice(i, i + 8);
    const results = await Promise.all(batch.map(async game => {
      try {
        const data = await steamApi('ISteamUserStats/GetPlayerAchievements/v1/', { steamid: steamId, appid: game.appid });
        const list = data?.playerstats?.achievements;
        if (!data?.playerstats?.success || !Array.isArray(list)) return null;
        return { unlocked: list.filter(a => a.achieved === 1).length, total: list.length };
      } catch { return null; }
    }));
    for (const item of results) if (item) { unlocked += item.unlocked; total += item.total; supportedGames++; }
  }
  return {
    provider: 'Steam',
    profile: { steamid: steamId, personaname: profile.personaname, avatarfull: profile.avatarfull, avatarmedium: profile.avatarmedium, profileurl: profile.profileurl, personastate: profile.personastate },
    games: games.map(g => ({ appid: g.appid, name: g.name, playtime_forever: g.playtime_forever || 0, playtime_2weeks: g.playtime_2weeks || 0, platform: 'Steam' })),
    achievements: { unlocked, total, supportedGames },
  };
}

async function xboxRequest(path, account) {
  return fetchJson(`https://${path}`, { headers: { Authorization: `XBL3.0 x=${account.userHash};${account.xstsToken}`, 'x-xbl-contract-version': '2' } });
}
async function refreshXboxTokens(account) {
  if (!account.refreshToken) throw new Error('Xbox sign-in expired. Please reconnect your Microsoft account.');
  const form = new URLSearchParams({ client_id: MICROSOFT_CLIENT_ID, client_secret: MICROSOFT_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: account.refreshToken, scope: 'xboxlive.signin xboxlive.offline_access' });
  const microsoft = await fetchJson('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
  const userToken = await fetchJson('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
    body: JSON.stringify({ RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT', Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${microsoft.access_token}` } }),
  });
  const xsts = await fetchJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
    body: JSON.stringify({ Properties: { SandboxId: 'RETAIL', UserTokens: [userToken.Token] }, RelyingParty: 'http://xboxlive.com', TokenType: 'JWT' }),
  });
  const claims = xsts?.DisplayClaims?.xui?.[0];
  if (!xsts.Token || !claims?.uhs || (claims.xid && String(claims.xid) !== String(account.xuid))) throw new Error('Could not refresh the linked Xbox identity. Please sign in again.');
  account.xstsToken = xsts.Token;
  account.userHash = claims.uhs;
  account.refreshToken = microsoft.refresh_token || account.refreshToken;
  account.microsoftExpiresAt = Date.now() + Number(microsoft.expires_in || 3600) * 1000;
}

async function xboxDashboard(account) {
  if (account.microsoftExpiresAt && account.microsoftExpiresAt < Date.now() + 5 * 60 * 1000) await refreshXboxTokens(account);
  const xuid = account.xuid;
  let profile = null, titles = [], achievements = null;
  const notes = [];
  try {
    const p = await xboxRequest(`profile.xboxlive.com/users/xuid(${encodeURIComponent(xuid)})/profile/settings?settings=Gamertag,GameDisplayPicRaw,AccountTier`, account);
    const item = p?.profileUsers?.[0]?.settings || [];
    const values = Object.fromEntries(item.map(v => [v.id, v.value]));
    profile = { personaname: values.Gamertag || 'Xbox player', avatarfull: values.GameDisplayPicRaw || '', provider: 'Xbox', xuid };
  } catch (e) { notes.push(`Xbox profile details unavailable: ${e.message}`); }
  try {
    const history = await xboxRequest(`titlehub.xboxlive.com/users/xuid(${encodeURIComponent(xuid)})/titles/titlehistory/decoration/achievement`, account);
    titles = (history?.titles || []).map(t => ({ appid: String(t.titleId || t.xboxTitleId || t.name), name: t.name || t.titleName || 'Xbox game', playtime_forever: null, platform: 'Xbox', image: t.displayImage || null }));
    const totals = (history?.titles || []).reduce((acc, t) => {
      const a = t.achievement || t.achievements || {};
      acc.unlocked += Number(a.currentAchievements || a.unlocked || 0);
      acc.total += Number(a.totalAchievements || a.total || 0);
      return acc;
    }, { unlocked: 0, total: 0 });
    if (totals.total > 0) achievements = totals;
  } catch (e) { notes.push(`Xbox game history is not available for this account or service permission: ${e.message}`); }
  if (!profile && !titles.length) throw new Error(notes.join(' '));
  return { provider: 'Xbox', profile, games: titles, achievements, achievementTotal: achievements?.total ?? null, note: [...notes, 'Xbox playtime is not exposed consistently by the available account endpoints, so GameDash does not invent playtime figures.'].join(' ') };
}

// Temporary testing route that takes the Steam ID directly
app.get('/test-steam/:steamid', async (req, res) => {
  try {
    const data = await steamDashboard(req.params.steamid);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const data = req.account.provider === 'Steam'
      ? await steamDashboard(req.account.steamId)
      : await xboxDashboard(req.account);
    res.set('Cache-Control', 'private, no-store');
    res.json(data);
  } catch (error) {
    console.error('Dashboard error:', error.message);
    res.status(502).json({ error: 'Could not retrieve gaming data from the connected provider.', note: error.message });
  }
});
app.post('/auth/logout', requireAuth, (req, res) => { sessions.delete(req.auth.sid); res.json({ ok: true }); });
app.get('/health', (_req, res) => res.json({ ok: true, providers: ['Steam', 'Xbox'] }));

app.listen(PORT, () => console.log(`GameDash auth/data service listening on ${PORT}`));
