// Secure Steam API proxy for GameDash. Run this on a trusted server, never inside the mobile app.
// Required environment variable: STEAM_API_KEY (keep it private).
const express = require('express');
const cors = require('cors');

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
    const [summary, owned] = await Promise.all([
      steam('ISteamUser/GetPlayerSummaries/v2/', { steamids: steamId }),
      steam('IPlayerService/GetOwnedGames/v1/', { steamid: steamId, include_appinfo: 1, include_played_free_games: 1 }),
    ]);
    const profile = summary?.response?.players?.[0] || null;
    const games = owned?.response?.games || [];
    if (!profile) return res.status(404).json({ error: 'Steam profile not found or unavailable.' });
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
      games: games.map(g => ({ appid: g.appid, name: g.name, playtime_forever: g.playtime_forever || 0, playtime_2weeks: g.playtime_2weeks || 0, platform: 'Steam' })),
      achievements: { unlocked, total, supportedGames, note: 'Only games whose achievement data is publicly available are counted.' },
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Steam dashboard error:', error.message);
    return res.status(502).json({ error: 'Steam could not provide the requested data.' });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log(`GameDash Steam proxy listening on ${PORT}`));
