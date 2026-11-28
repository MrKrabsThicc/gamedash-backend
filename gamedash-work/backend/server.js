// Secure Steam API proxy for GameDash. Run this on a trusted server, never inside the mobile app.
// Required environment variable: STEAM_API_KEY (keep it private).
const express = require('express');
const cors = require('cors');
const friendsApi = require('./friends');

const app = express();
app.use(cors({ origin: process.env.APP_ORIGIN || '*' }));
const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.STEAM_API_KEY;
const STEAM_API = 'https://api.steampowered.com';

async function steam(path, params) {
  const url = new URL(`${STEAM_API}/${path}`);
  for (const [key, value] of Object.entries({ key: API_KEY, ...params })) url.searchParams.set(key, String(value));
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Steam API ${response.status}`);
  return response.json();
}

async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try { results[index] = await task(items[index]); }
      catch { results[index] = null; }
    }
  });
  await Promise.all(workers);
  return results;
}

app.get('/steam/dashboard', async (req, res) => {
  const steamId = String(req.query.steamId || '');
  if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: 'A valid 17-digit Steam ID is required.' });
  if (!API_KEY) return res.status(503).json({ error: 'Steam API is not configured on the server.' });
  try {
    const [summary, owned, recentlyPlayed] = await Promise.all([
      steam('ISteamUser/GetPlayerSummaries/v2/', { steamids: steamId }),
      // include_family_licenses is an undocumented Steam option; when Steam returns
      // family_shared flags, use them. If it ignores the option, do not guess ownership.
      steam('IPlayerService/GetOwnedGames/v1/', { steamid: steamId, include_appinfo: 1, include_played_free_games: 1, include_family_licenses: 1 }),
      steam('IPlayerService/GetRecentlyPlayedGames/v1/', { steamid: steamId, count: 100 }),
    ]);
    const profile = summary?.response?.players?.[0] || null;
    const ownedGames = owned?.response?.games || [];
    const recentGames = recentlyPlayed?.response?.games || [];
    if (!profile) return res.status(404).json({ error: 'Steam profile not found or unavailable.' });
    // Only label family games when Steam explicitly supplies a family_shared flag.
    // Recently played titles missing from the owned list are included for continuity,
    // but their ownership is marked unknown rather than incorrectly calling them family-shared.
    const gamesById = new Map(ownedGames.map(game => [Number(game.appid), {
      ...game, platform: game.family_shared ? 'Steam Family' : 'Steam',
    }]));
    for (const game of recentGames) {
      const appid = Number(game.appid);
      if (!gamesById.has(appid)) {
        gamesById.set(appid, {
          ...game,
          playtime_forever: Number(game.playtime_forever) || 0,
          playtime_2weeks: Number(game.playtime_2weeks) || 0,
          platform: 'Steam (ownership unverified)',
        });
      }
    }
    const games = [...gamesById.values()];
    const achievementResults = await mapLimit(games, 8, async game => {
      const result = await steam('ISteamUserStats/GetPlayerAchievements/v1/', { steamid: steamId, appid: game.appid });
      const entries = result?.playerstats?.achievements;
      if (!result?.playerstats?.success || !Array.isArray(entries)) return null;
      return { unlocked: entries.filter(a => a.achieved === 1).length, total: entries.length };
    });
    let unlocked = 0, total = 0, supportedGames = 0;
    for (const item of achievementResults) {
      if (!item) continue;
      unlocked += item.unlocked; total += item.total; supportedGames++;
    }
    res.set('Cache-Control', 'private, max-age=120');
    return res.json({
      profile: { personaname: profile.personaname, avatarfull: profile.avatarfull, avatarmedium: profile.avatarmedium, profileurl: profile.profileurl, personastate: profile.personastate },
      games: games.map((g, index) => ({
        appid: g.appid, name: g.name,
        playtime_forever: g.playtime_forever || 0,
        playtime_2weeks: g.playtime_2weeks || 0,
        rtime_last_played: Number(g.rtime_last_played) || 0,
        platform: g.platform || 'Steam',
        familyShared: !!g.family_shared,
        achievements: achievementResults[index],
      })),
      achievements: { unlocked, total, supportedGames, note: 'Only games whose achievement data is publicly available are counted.' },
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Steam dashboard error:', error.message);
    return res.status(502).json({ error: 'Steam could not provide the requested data.' });
  }
});

// Public Steam Store endpoints: no user credentials or Steam Web API key required.
const storeCache = new Map();
const STORE_TTL_MS = 10 * 60 * 1000;
async function cachedStoreJson(cacheKey, url) {
  const cached = storeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < STORE_TTL_MS) return cached.value;
  const response = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!response.ok) throw new Error(`Steam Store ${response.status}`);
  const value = await response.json();
  storeCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

app.get('/steam/store-search', async (req, res) => {
  const term = String(req.query.term || '').trim().slice(0, 100);
  if (term.length < 2) return res.status(400).json({ error: 'Enter at least two characters.' });
  try {
    const url = new URL('https://store.steampowered.com/api/storesearch/');
    url.searchParams.set('term', term);
    url.searchParams.set('cc', 'gb');
    url.searchParams.set('l', 'english');
    const data = await cachedStoreJson(`search:${term.toLowerCase()}`, url);
    const items = (Array.isArray(data.items) ? data.items : []).filter(item => item.type === 'app').slice(0, 8).map(item => ({
      appid: Number(item.id), name: String(item.name || ''), price: item.price?.final_formatted || item.price?.initial_formatted || 'Price unavailable',
    })).filter(item => Number.isInteger(item.appid) && item.appid > 0);
    return res.json({ items });
  } catch (error) {
    console.error('Steam Store search error:', error.message);
    return res.status(502).json({ error: 'Steam Store search is temporarily unavailable.' });
  }
});

app.get('/steam/price', async (req, res) => {
  const appid = String(req.query.appid || '');
  if (!/^\d{1,10}$/.test(appid) || Number(appid) <= 0) return res.status(400).json({ error: 'A valid Steam app ID is required.' });
  try {
    const url = new URL('https://store.steampowered.com/api/appdetails');
    url.searchParams.set('appids', appid);
    url.searchParams.set('cc', 'gb');
    url.searchParams.set('l', 'english');
    url.searchParams.set('filters', 'price_overview');
    const payload = await cachedStoreJson(`price:${appid}`, url);
    const entry = payload?.[appid];
    if (!entry?.success) return res.json({ available: false, appid: Number(appid), reason: 'No UK price is currently listed.' });
    const data = entry.data || {};
    const price = data.price_overview;
    if (!price) return res.json({ available: true, appid: Number(appid), is_free: !!data.is_free, final: data.is_free ? 0 : null, final_formatted: data.is_free ? 'Free' : 'Price unavailable', initial_formatted: null, discount_percent: 0 });
    return res.json({ available: true, appid: Number(appid), currency: price.currency, initial: price.initial, final: price.final, initial_formatted: price.initial_formatted, final_formatted: price.final_formatted, discount_percent: price.discount_percent || 0 });
  } catch (error) {
    console.error('Steam Store price error:', error.message);
    return res.status(502).json({ error: 'Steam Store price lookup is temporarily unavailable.' });
  }
});

// SteamGridDB proxy. Configure STEAMGRIDDB_API_KEY in the backend host's environment.
// Never send this key to the client. API v2 uses Bearer authentication.
const sgdbCache = new Map();
const SGDB_TTL_MS = 10 * 60 * 1000;
async function steamGridDb(path) {
  if (!process.env.STEAMGRIDDB_API_KEY) {
    const error = new Error('SteamGridDB is not configured on the server.');
    error.status = 503;
    throw error;
  }
  const key = path;
  const cached = sgdbCache.get(key);
  if (cached && Date.now() - cached.at < SGDB_TTL_MS) return cached.value;
  const response = await fetch(`https://www.steamgriddb.com/api/v2/${path}`, {
    headers: { Authorization: `Bearer ${process.env.STEAMGRIDDB_API_KEY}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 401 || response.status === 403) {
    const error = new Error('SteamGridDB rejected the server API key.');
    error.status = 502;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`SteamGridDB request failed (${response.status}).`);
    error.status = 502;
    throw error;
  }
  const payload = await response.json();
  const value = Array.isArray(payload?.data) ? payload.data : [];
  sgdbCache.set(key, { at: Date.now(), value });
  if (sgdbCache.size > 250) sgdbCache.delete(sgdbCache.keys().next().value);
  return value;
}

app.get('/steamgriddb/search', async (req, res) => {
  const term = String(req.query.term || '').trim().slice(0, 80);
  if (term.length < 2) return res.status(400).json({ error: 'Enter at least two characters.' });
  try {
    const data = await steamGridDb(`search/autocomplete/${encodeURIComponent(term)}`);
    return res.json({ items: data.slice(0, 10).map(item => ({
      id: Number(item.id), name: String(item.name || ''), types: Array.isArray(item.types) ? item.types : [],
    })) });
  } catch (error) {
    console.error('SteamGridDB search error:', error.message);
    return res.status(error.status || 502).json({ error: error.status === 503 ? error.message : 'SteamGridDB search is temporarily unavailable.' });
  }
});

app.get('/steamgriddb/artwork', async (req, res) => {
  const gameId = String(req.query.gameId || '');
  const type = String(req.query.type || 'grids');
  const allowedTypes = new Set(['grids', 'heroes', 'logos', 'icons']);
  if (!Number.isInteger(Number(gameId)) || Number(gameId) <= 0 || !allowedTypes.has(type)) {
    return res.status(400).json({ error: 'A valid SteamGridDB game and artwork type are required.' });
  }
  try {
    const dimensions = type === 'grids' ? '?dimensions=600x900' : type === 'heroes' ? '?dimensions=1920x620' : '';
    const data = await steamGridDb(`${type}/game/${gameId}${dimensions}`);
    return res.json({ items: data.slice(0, 60).map(item => ({
      id: Number(item.id), url: String(item.url || ''), thumb: String(item.thumb || item.url || ''),
      width: Number(item.width) || null, height: Number(item.height) || null,
      style: String(item.style || ''), author: String(item.author?.name || ''),
    })).filter(item => item.url.startsWith('https://') && item.thumb.startsWith('https://')) });
  } catch (error) {
    console.error('SteamGridDB artwork error:', error.message);
    return res.status(error.status || 502).json({ error: error.status === 503 ? error.message : 'SteamGridDB artwork is temporarily unavailable.' });
  }
});

app.use('/auth', friendsApi.authRouter);
app.use('/friends', friendsApi.router);

app.get('/health', (_req, res) => res.json({ ok: true, steamGridDbConfigured: !!process.env.STEAMGRIDDB_API_KEY, accountsConfigured: friendsApi.configured }));
app.listen(PORT, () => console.log(`GameDash Steam proxy listening on ${PORT}`));
