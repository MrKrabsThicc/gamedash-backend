import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, Linking, Modal, SafeAreaView,
  ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const DEFAULT_SETTINGS = {
  displayName: '', avatarUrl: '', apiBaseUrl: '', inviteCode: '',
  theme: 'Neon', accent: '#8B5CF6', shortcuts: ['Home', 'Library', 'Social', 'Store', 'Settings', 'Profile'],
  showRecentPlaytime: true,
};
const THEMES = {
  Neon: { bg: '#090B12', panel: '#131725', panel2: '#1A2030', border: '#283149', text: '#F4F6FF', muted: '#929BB2', accent: '#8B5CF6', good: '#43D9A3' },
  Xbox: { bg: '#080D09', panel: '#111B13', panel2: '#19271B', border: '#29402D', text: '#F2FFF4', muted: '#9AA99C', accent: '#107C10', good: '#6BE675' },
  PlayStation: { bg: '#080D1A', panel: '#111B31', panel2: '#192744', border: '#2A3C62', text: '#F3F7FF', muted: '#9BAAC7', accent: '#3985FF', good: '#65C8FF' },
  Steam: { bg: '#101820', panel: '#192630', panel2: '#223542', border: '#344B5B', text: '#F1F5F8', muted: '#9BAAB4', accent: '#66C0F4', good: '#8BD7A8' },
  Sunset: { bg: '#160D16', panel: '#251426', panel2: '#351C30', border: '#51304A', text: '#FFF3F7', muted: '#C0A0B2', accent: '#FF7B54', good: '#F3C969' },
};
const NAV = [
  { id: 'Home', icon: '⌂' }, { id: 'Library', icon: '▣' },
  { id: 'Social', icon: '♧' }, { id: 'Store', icon: '▤' },
];

const parseDashboard = (data) => ({
  profile: data?.profile || null,
  games: Array.isArray(data?.games) ? data.games : [],
  achievements: data?.achievements && Number.isFinite(Number(data.achievements.unlocked))
    ? Number(data.achievements.unlocked) : null,
  achievementTotal: data?.achievements && Number.isFinite(Number(data.achievements.total))
    ? Number(data.achievements.total) : null,
});

export default function App() {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [activeTab, setActiveTab] = useState('Home');
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [games, setGames] = useState([]);
  const [steamProfile, setSteamProfile] = useState(null);
  const [authTokens, setAuthTokens] = useState({});
  const [connectedProvider, setConnectedProvider] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [achievements, setAchievements] = useState(null);
  const [achievementTotal, setAchievementTotal] = useState(null);
  const [loading, setLoading] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [draft, setDraft] = useState(DEFAULT_SETTINGS);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('playtime');

  const theme = THEMES[settings.theme] || THEMES.Neon;
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const profileName = settings.displayName.trim() || steamProfile?.personaname || 'Player One';
  const avatar = settings.avatarUrl.trim() || steamProfile?.avatarfull || steamProfile?.avatarmedium;

  useEffect(() => {
    (async () => {
      try {
        const saved = await AsyncStorage.getItem('gamedash-settings-v1');
        if (saved) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(saved) });
        const tokens = await AsyncStorage.getItem('gamedash-auth-tokens-v1');
        if (tokens) setAuthTokens(JSON.parse(tokens));
      } catch (e) { console.warn('Could not load saved settings', e); }
    })();
  }, []);

  const saveSettings = async (next) => {
    setSettings(next);
    try { await AsyncStorage.setItem('gamedash-settings-v1', JSON.stringify(next)); }
    catch (e) { Alert.alert('Could not save settings', 'Check that the app has storage access and try again.'); }
  };

  const loadDashboard = useCallback(async () => {
    if (!settings.apiBaseUrl.trim()) {
      setConnectionError('Add your secure GameDash backend URL in Settings before connecting accounts.');
      return;
    }
    const linked = Object.entries(authTokens).filter(([, token]) => Boolean(token));
    if (!linked.length) {
      setConnectionError('Connect Steam or Xbox in Settings to load your own gaming data.');
      return;
    }
    setLoading(true); setConnectionError('');
    try {
      const base = settings.apiBaseUrl.trim().replace(/\/$/, '');
      const results = await Promise.all(linked.map(async ([provider, token]) => {
        try {
          const response = await fetch(`${base}/dashboard`, { headers: { Authorization: `Bearer ${token}` } });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.note || body.error || `server returned ${response.status}`);
          return { provider, payload: body };
        } catch (error) { return { provider, error: error.message }; }
      }));
      const payloads = results.filter(r => r.payload).map(r => r.payload);
      const allGames = payloads.flatMap(p => p.games || []);
      const achievementRows = payloads.map(p => p.achievements).filter(a => a && Number.isFinite(Number(a.unlocked)) && Number.isFinite(Number(a.total)));
      const combinedAchievements = achievementRows.length ? { unlocked: achievementRows.reduce((n, a) => n + Number(a.unlocked), 0), total: achievementRows.reduce((n, a) => n + Number(a.total), 0) } : null;
      const preferredProfile = payloads.find(p => p.provider === 'Steam' && p.profile)?.profile || payloads.find(p => p.profile)?.profile || null;
      setGames(allGames);
      setSteamProfile(preferredProfile);
      setAchievements(combinedAchievements?.unlocked ?? null);
      setAchievementTotal(combinedAchievements?.total ?? null);
      setConnectedProvider(payloads.map(p => p.provider).filter(Boolean).join(' + '));
      const notes = [...payloads.map(p => p.note).filter(Boolean), ...results.filter(r => r.error).map(r => `${r.provider}: ${r.error}`)];
      if (notes.length) setConnectionError(notes.join(' '));
      else if (!allGames.length && !preferredProfile) setConnectionError('No gaming data was returned. Check your account privacy settings.');
      if (!payloads.length) setConnectionError(notes.join(' ') || 'No connected platform returned data.');
    } catch (e) {
      setConnectionError(`Could not load gaming data: ${e.message}. Check your backend URL and account connection.`);
    } finally { setLoading(false); }
  }, [settings.apiBaseUrl, authTokens]);

  const connectPlatform = async (platform) => {
    if (!settings.apiBaseUrl.trim()) {
      Alert.alert('Backend URL required', 'Enter your deployed GameDash backend URL in Settings first.');
      return;
    }
    const base = settings.apiBaseUrl.trim().replace(/\/$/, '');
    setAuthBusy(true);
    try {
      const params = new URLSearchParams({ returnScheme: 'gamedash' });
      if (settings.inviteCode.trim()) params.set('inviteCode', settings.inviteCode.trim());
      await Linking.openURL(`${base}/auth/${platform}?${params.toString()}`);
    }
    catch { Alert.alert('Could not open sign-in', 'Check the backend URL and try again.'); }
    finally { setAuthBusy(false); }
  };

  const finishAuth = useCallback(async (url) => {
    if (!url || !url.startsWith('gamedash://auth')) return;
    const query = url.split('?')[1] || '';
    const params = new URLSearchParams(query);
    const token = params.get('token');
    const provider = (params.get('provider') || '').toLowerCase();
    const error = params.get('error');
    if (error) { setConnectionError(`Sign-in failed: ${error}`); return; }
    if (!token) return;
    if (!['steam', 'xbox'].includes(provider)) { setConnectionError('Sign-in returned an unknown provider.'); return; }
    setAuthTokens(previous => {
      const next = { ...previous, [provider]: token };
      AsyncStorage.setItem('gamedash-auth-tokens-v1', JSON.stringify(next)).catch(() => {});
      return next;
    });
    setConnectionError('Account connected. Loading your gaming data…');
  }, []);

  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => finishAuth(url));
    Linking.getInitialURL().then(finishAuth).catch(() => {});
    return () => sub.remove();
  }, [finishAuth]);

  const disconnectAccount = async () => {
    if (settings.apiBaseUrl.trim()) Object.values(authTokens).filter(Boolean).forEach(token => {
      fetch(`${settings.apiBaseUrl.trim().replace(/\/$/, '')}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    });
    setAuthTokens({}); setConnectedProvider(''); setSteamProfile(null); setGames([]); setAchievements(null); setAchievementTotal(null);
    await AsyncStorage.removeItem('gamedash-auth-tokens-v1');
    setConnectionError('No account connected. Sign in with Steam or Xbox in Settings.');
  };

  useEffect(() => { if (Object.values(authTokens).some(Boolean) && settings.apiBaseUrl.trim()) loadDashboard(); }, [loadDashboard, authTokens, settings.apiBaseUrl]);

  const totalMinutes = games.reduce((sum, game) => sum + (Number(game.playtime_forever) || 0), 0);
  const trackedPlaytimeCount = games.filter(game => game.playtime_forever != null).length;
  const totalHours = trackedPlaytimeCount ? Math.floor(totalMinutes / 60) : null;
  const filteredGames = useMemo(() => {
    const list = games.filter(g => (g.name || '').toLowerCase().includes(query.toLowerCase()));
    return list.sort((a, b) => sort === 'name' ? (a.name || '').localeCompare(b.name || '') : (Number(b.playtime_forever) || 0) - (Number(a.playtime_forever) || 0));
  }, [games, query, sort]);
  const topGames = [...games].sort((a, b) => (b.playtime_forever || 0) - (a.playtime_forever || 0)).slice(0, 5);

  const openPage = (page) => {
    setMenuOpen(false);
    if (page === 'Settings') { setDraft(settings); setSettingsOpen(true); return; }
    if (page === 'Profile') { setDraft(settings); setProfileOpen(true); return; }
    setActiveTab(page);
  };

  const openExternal = async (url) => {
    try { await Linking.openURL(url); } catch { Alert.alert('Unable to open link', 'Please try again later.'); }
  };

  const renderGame = ({ item }) => {
    const gameImage = item.image || (item.platform === 'Steam' ? `https://cdn.akamai.steamstatic.com/steam/apps/${item.appid}/header.jpg` : null);
    const gameUrl = item.platform === 'Xbox' ? `https://www.xbox.com/en-GB/Search/Results?q=${encodeURIComponent(item.name || '')}` : `https://store.steampowered.com/app/${item.appid}/`;
    const playtimeLabel = item.playtime_forever == null ? 'Playtime unavailable' : `${((Number(item.playtime_forever) || 0) / 60).toFixed(1)} hrs played`;
    return (
    <TouchableOpacity activeOpacity={0.85} onPress={() => openExternal(gameUrl)} style={styles.gameCard}>
      {gameImage ? <Image source={{ uri: gameImage }} style={styles.gameImage} /> : <View style={styles.gameImage} />}
      <View style={styles.gameDetails}>
        <Text numberOfLines={1} style={styles.gameTitle}>{item.name || `App ${item.appid}`}</Text>
        <Text style={styles.muted}>{item.platform || 'Steam'}  ·  {playtimeLabel}</Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </TouchableOpacity>
  );
  };

  const Header = () => (
    <View style={styles.header}>
      <TouchableOpacity style={styles.profileButton} onPress={() => openPage('Profile')}>
        {avatar ? <Image source={{ uri: avatar }} style={styles.avatar} /> : <View style={styles.avatarFallback}><Text style={styles.avatarInitial}>{profileName.slice(0, 1).toUpperCase()}</Text></View>}
        <View style={{ flex: 1 }}>
          <Text style={styles.brandName} numberOfLines={1}>{profileName}</Text>
          <Text style={styles.syncLine}>{connectedProvider ? `● ${connectedProvider} connected` : '● Gaming dashboard'}</Text>
        </View>
      </TouchableOpacity>
      <TouchableOpacity accessibilityLabel="Open menu" onPress={() => setMenuOpen(true)} style={styles.menuButton}>
        <Text style={styles.menuIcon}>☰</Text>
      </TouchableOpacity>
    </View>
  );

  const Stat = ({ value, label }) => (
    <View style={styles.statBox}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>
  );

  const Home = () => (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.welcomeRow}><View><Text style={styles.eyebrow}>YOUR GAMING OVERVIEW</Text><Text style={styles.pageTitle}>Welcome back, {profileName.split(' ')[0]}</Text></View><TouchableOpacity onPress={loadDashboard} style={styles.refreshButton}><Text style={styles.refreshText}>↻ Sync</Text></TouchableOpacity></View>
      <View style={styles.statsCard}>
        <Stat value={totalHours === null ? '—' : `${totalHours.toLocaleString()}h`} label="TOTAL PLAYTIME" />
        <View style={styles.statDivider} />
        <Stat value={achievements === null ? '—' : achievements.toLocaleString()} label="ACHIEVEMENTS" />
        <View style={styles.statDivider} />
        <Stat value={games.length ? games.length.toLocaleString() : '—'} label="GAMES" />
      </View>
      {achievements === null && <Text style={styles.footnote}>Achievement totals appear when your secure Steam connection supplies them. No estimated figures are shown.</Text>}
      <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>Most played games</Text><TouchableOpacity onPress={() => setActiveTab('Library')}><Text style={styles.linkText}>View library ›</Text></TouchableOpacity></View>
      {loading ? <ActivityIndicator color={theme.accent} size="large" style={{ marginTop: 28 }} /> : topGames.length ? topGames.map(game => <View key={game.appid}>{renderGame({ item: game })}</View>) : <View style={styles.emptyCard}><Text style={styles.emptyTitle}>Your games will appear here</Text><Text style={styles.muted}>{connectionError || 'Connect Steam through Settings to load your real library and playtime.'}</Text><TouchableOpacity onPress={() => openPage('Settings')} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Set up Steam connection</Text></TouchableOpacity></View>}
      <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>Quick access</Text></View>
      <View style={styles.quickGrid}>{NAV.map(n => <TouchableOpacity key={n.id} style={styles.quickCard} onPress={() => setActiveTab(n.id)}><Text style={styles.quickIcon}>{n.icon}</Text><Text style={styles.quickLabel}>{n.id}</Text></TouchableOpacity>)}</View>
    </ScrollView>
  );

  const Library = () => (
    <View style={styles.flexContent}>
      <View style={styles.contentHeader}><Text style={styles.eyebrow}>YOUR COLLECTION</Text><Text style={styles.pageTitle}>Game library</Text><Text style={styles.muted}>{games.length} games · {totalHours === null ? 'playtime unavailable' : `${totalHours.toLocaleString()} tracked hours`}</Text></View>
      <TextInput value={query} onChangeText={setQuery} placeholder="Search your games..." placeholderTextColor={theme.muted} style={styles.searchInput} />
      <View style={styles.sortRow}><Text style={styles.muted}>Sort by</Text><TouchableOpacity onPress={() => setSort(sort === 'playtime' ? 'name' : 'playtime')} style={styles.sortButton}><Text style={styles.sortText}>{sort === 'playtime' ? 'Most played ↓' : 'Name A–Z'}</Text></TouchableOpacity></View>
      {loading ? <ActivityIndicator color={theme.accent} style={{ marginTop: 30 }} /> : filteredGames.length ? <FlatList data={filteredGames} keyExtractor={g => String(g.appid)} renderItem={renderGame} contentContainerStyle={{ paddingBottom: 24 }} /> : <View style={styles.emptyCard}><Text style={styles.emptyTitle}>No games to show</Text><Text style={styles.muted}>{games.length ? 'Try a different search.' : 'Connect your Steam account in Settings to load your collection.'}</Text></View>}
    </View>
  );

  const Social = () => (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>YOUR GAMING NETWORK</Text><Text style={styles.pageTitle}>Social</Text>
      {connectedProvider.includes('Steam') && <View style={styles.featureCard}><Text style={styles.featureIcon}>♧</Text><Text style={styles.featureTitle}>Steam community</Text><Text style={styles.muted}>Open your Steam profile, activity feed and friends list. Friend data is not displayed here until a secure friends integration is configured.</Text><TouchableOpacity onPress={() => openExternal(`https://steamcommunity.com/profiles/${steamProfile?.steamid || ''}/`)} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Open Steam profile ↗</Text></TouchableOpacity></View>}{connectedProvider.includes('Xbox') && <View style={styles.featureCard}><Text style={styles.featureIcon}>✦</Text><Text style={styles.featureTitle}>Xbox profile</Text><Text style={styles.muted}>Open your Xbox profile and community activity.</Text><TouchableOpacity onPress={() => openExternal(`https://account.xbox.com/en-GB/Profile?gamertag=${encodeURIComponent(steamProfile?.personaname || '')}`)} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Open Xbox profile ↗</Text></TouchableOpacity></View>}
      <View style={styles.featureCard}><Text style={styles.featureTitle}>Community shortcuts</Text><ActionRow label="Steam discussions" onPress={() => openExternal('https://steamcommunity.com/discussions/')} styles={styles} /><ActionRow label="Steam groups" onPress={() => openExternal('https://steamcommunity.com/my/groups/')} styles={styles} /><ActionRow label="Steam activity" onPress={() => openExternal('https://steamcommunity.com/my/home/')} styles={styles} /></View>
    </ScrollView>
  );

  const Store = () => (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>DISCOVER SOMETHING NEW</Text><Text style={styles.pageTitle}>Store</Text>
      <View style={styles.featureCard}><Text style={styles.featureIcon}>▤</Text><Text style={styles.featureTitle}>Steam Store</Text><Text style={styles.muted}>Browse games, new releases, specials and your Steam wishlist. Store purchases and checkout remain on Steam's official website.</Text><TouchableOpacity onPress={() => openExternal('https://store.steampowered.com/')} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Browse Steam Store ↗</Text></TouchableOpacity></View>
      <View style={styles.featureCard}><Text style={styles.featureTitle}>Explore Steam</Text><ActionRow label="Special offers" onPress={() => openExternal('https://store.steampowered.com/specials/')} styles={styles} /><ActionRow label="New & trending" onPress={() => openExternal('https://store.steampowered.com/explore/new/')} styles={styles} /><ActionRow label="Wishlist" onPress={() => openExternal('https://store.steampowered.com/wishlist/')} styles={styles} /></View><View style={styles.featureCard}><Text style={styles.featureTitle}>Xbox Store</Text><Text style={styles.muted}>Browse Xbox games and deals using the official Xbox store.</Text><TouchableOpacity onPress={() => openExternal('https://www.xbox.com/en-GB/games/all-games')} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Browse Xbox Store ↗</Text></TouchableOpacity></View>
    </ScrollView>
  );

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={theme.bg} />
      <Header />
      <View style={{ flex: 1 }}>
        {activeTab === 'Home' && <Home />}{activeTab === 'Library' && <Library />}{activeTab === 'Social' && <Social />}{activeTab === 'Store' && <Store />}
      </View>
      <View style={styles.bottomNav}>{NAV.map(n => <TouchableOpacity key={n.id} style={styles.navItem} onPress={() => setActiveTab(n.id)}><Text style={[styles.navIcon, activeTab === n.id && styles.navActive]}>{n.icon}</Text><Text style={[styles.navLabel, activeTab === n.id && styles.navActive]}>{n.id}</Text></TouchableOpacity>)}</View>

      <Modal transparent visible={menuOpen} animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <View style={styles.modalBackdrop}><TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setMenuOpen(false)} /><View style={styles.menuPanel}><View style={styles.menuHeading}><Text style={styles.menuTitle}>Quick menu</Text><TouchableOpacity onPress={() => setMenuOpen(false)}><Text style={styles.closeText}>✕</Text></TouchableOpacity></View>
          <TouchableOpacity style={styles.menuProfile} onPress={() => openPage('Profile')}>{avatar ? <Image source={{ uri: avatar }} style={styles.avatar} /> : <View style={styles.avatarFallback}><Text style={styles.avatarInitial}>{profileName.slice(0,1).toUpperCase()}</Text></View>}<View style={{ flex: 1 }}><Text style={styles.brandName}>{profileName}</Text><Text style={styles.muted}>Profile & account</Text></View><Text style={styles.chevron}>›</Text></TouchableOpacity>
          <Text style={styles.menuSectionLabel}>SHORTCUTS</Text>
          {settings.shortcuts.map((item, i) => <TouchableOpacity key={`${item}-${i}`} style={styles.menuItem} onPress={() => openPage(item)}><Text style={styles.menuItemText}>{item}</Text><Text style={styles.chevron}>›</Text></TouchableOpacity>)}
          <TouchableOpacity style={[styles.menuItem, { marginTop: 10 }]} onPress={() => openPage('Settings')}><Text style={styles.menuItemText}>⚙  Settings & themes</Text><Text style={styles.chevron}>›</Text></TouchableOpacity>
        </View></View>
      </Modal>

      <SettingsModal visible={settingsOpen} onClose={() => setSettingsOpen(false)} draft={draft} setDraft={setDraft} onSave={() => { saveSettings(draft); setSettingsOpen(false); }} styles={styles} theme={theme} onConnect={connectPlatform} onDisconnect={disconnectAccount} connectedProvider={connectedProvider} authBusy={authBusy} />
      <ProfileModal visible={profileOpen} onClose={() => setProfileOpen(false)} draft={draft} setDraft={setDraft} onSave={() => { saveSettings(draft); setProfileOpen(false); }} styles={styles} theme={theme} steamProfile={steamProfile} />
    </SafeAreaView>
  );
}

function ActionRow({ label, onPress, styles }) { return <TouchableOpacity onPress={onPress} style={styles.actionRow}><Text style={styles.actionLabel}>{label}</Text><Text style={styles.chevron}>↗</Text></TouchableOpacity>; }

function SettingsModal({ visible, onClose, draft, setDraft, onSave, styles, theme, onConnect, onDisconnect, connectedProvider, authBusy }) {
  const toggleShortcut = (name) => setDraft(d => ({ ...d, shortcuts: d.shortcuts.includes(name) ? d.shortcuts.filter(x => x !== name) : [...d.shortcuts, name] }));
  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}><SafeAreaView style={styles.modalPage}><View style={styles.modalTop}><Text style={styles.modalTitle}>Settings</Text><TouchableOpacity onPress={onClose}><Text style={styles.closeText}>✕</Text></TouchableOpacity></View><ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
    <Text style={styles.fieldLabel}>APPEARANCE</Text><Text style={styles.muted}>Choose a complete colour theme</Text><View style={styles.themeGrid}>{Object.entries(THEMES).map(([name, t]) => <TouchableOpacity key={name} onPress={() => setDraft(d => ({ ...d, theme: name }))} style={[styles.themeChoice, { borderColor: draft.theme === name ? t.accent : theme.border }]}><View style={{ flexDirection: 'row', gap: 5 }}><View style={[styles.themeDot, { backgroundColor: t.bg }]} /><View style={[styles.themeDot, { backgroundColor: t.panel }]} /><View style={[styles.themeDot, { backgroundColor: t.accent }]} /></View><Text style={styles.themeName}>{name}{draft.theme === name ? ' ✓' : ''}</Text></TouchableOpacity>)}</View>
    <Text style={styles.fieldLabel}>ACCOUNT CONNECTIONS</Text><Text style={styles.muted}>Link Steam and Xbox independently. Each friend signs into their own accounts; GameDash never asks for provider passwords directly.</Text><Field label="Secure GameDash backend URL" value={draft.apiBaseUrl} onChangeText={v => setDraft(d => ({ ...d, apiBaseUrl: v }))} placeholder="https://your-api.example.com" styles={styles} /><Field label="Friends-only invite code (if enabled)" value={draft.inviteCode} onChangeText={v => setDraft(d => ({ ...d, inviteCode: v }))} placeholder="Ask the app owner for the invite code" styles={styles} /><TouchableOpacity disabled={authBusy} onPress={() => onConnect('steam')} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Sign in with Steam</Text></TouchableOpacity><TouchableOpacity disabled={authBusy} onPress={() => onConnect('xbox')} style={[styles.primaryButton, { backgroundColor: '#107C10' }]}><Text style={styles.primaryButtonText}>Sign in with Xbox</Text></TouchableOpacity>{connectedProvider ? <><Text style={[styles.helper, { marginTop: 10 }]}>Connected platforms: {connectedProvider}</Text><TouchableOpacity onPress={onDisconnect} style={[styles.sortButton, { alignSelf: 'flex-start', marginTop: 8 }]}><Text style={styles.sortText}>Disconnect all platforms</Text></TouchableOpacity></> : null}<Text style={styles.helper}>Steam uses Steam OpenID. Xbox uses Microsoft sign-in and Xbox services authentication. Your credentials are entered only on the official provider sign-in pages.</Text>
    <Text style={styles.fieldLabel}>MENU SHORTCUTS</Text><Text style={styles.muted}>Choose which shortcuts appear in the hamburger menu.</Text>{['Home', 'Library', 'Social', 'Store', 'Settings', 'Profile'].map(item => <View key={item} style={styles.switchRow}><Text style={styles.fieldText}>{item}</Text><Switch value={draft.shortcuts.includes(item)} onValueChange={() => toggleShortcut(item)} trackColor={{ false: theme.border, true: theme.accent }} thumbColor="#FFFFFF" /></View>)}
    <TouchableOpacity onPress={onSave} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Save settings</Text></TouchableOpacity>
  </ScrollView></SafeAreaView></Modal>;
}

function ProfileModal({ visible, onClose, draft, setDraft, onSave, styles, theme, steamProfile }) {
  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}><SafeAreaView style={styles.modalPage}><View style={styles.modalTop}><Text style={styles.modalTitle}>Your profile</Text><TouchableOpacity onPress={onClose}><Text style={styles.closeText}>✕</Text></TouchableOpacity></View><ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
    <View style={styles.profilePreview}>{draft.avatarUrl ? <Image source={{ uri: draft.avatarUrl }} style={styles.largeAvatar} /> : <View style={styles.largeAvatarFallback}><Text style={styles.largeAvatarInitial}>{(draft.displayName || steamProfile?.personaname || 'P').slice(0,1).toUpperCase()}</Text></View>}<Text style={styles.profilePreviewName}>{draft.displayName || steamProfile?.personaname || 'Player One'}</Text><Text style={styles.muted}>Custom display profile</Text></View>
    <Field label="Display name" value={draft.displayName} onChangeText={v => setDraft(d => ({ ...d, displayName: v }))} placeholder={steamProfile?.personaname || 'Enter a display name'} styles={styles} /><Field label="Profile picture URL" value={draft.avatarUrl} onChangeText={v => setDraft(d => ({ ...d, avatarUrl: v }))} placeholder="https://.../avatar.jpg" styles={styles} /><Text style={styles.helper}>Use a direct image URL. Leave either field blank to use your connected gaming profile details when available.</Text>
    <TouchableOpacity onPress={onSave} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Save profile</Text></TouchableOpacity>
  </ScrollView></SafeAreaView></Modal>;
}
function Field({ label, value, onChangeText, placeholder, styles }) { return <View style={{ marginTop: 14 }}><Text style={styles.fieldLabel}>{label}</Text><TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor="#8791A6" autoCapitalize="none" style={styles.fieldInput} /></View>; }

function makeStyles(t) { return StyleSheet.create({
  container: { flex: 1, backgroundColor: t.bg }, flexContent: { flex: 1, paddingHorizontal: 16 },
  header: { minHeight: 68, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: t.border },
  profileButton: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 11 }, avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: t.panel2 }, avatarFallback: { width: 40, height: 40, borderRadius: 20, backgroundColor: t.panel2, borderWidth: 1, borderColor: t.accent, alignItems: 'center', justifyContent: 'center' }, avatarInitial: { color: t.accent, fontSize: 17, fontWeight: '800' }, brandName: { color: t.text, fontSize: 14, fontWeight: '800' }, syncLine: { color: t.good, fontSize: 10, marginTop: 3 }, menuButton: { padding: 9, borderRadius: 10, backgroundColor: t.panel }, menuIcon: { color: t.text, fontSize: 21 },
  content: { padding: 16, paddingBottom: 26 }, contentHeader: { paddingTop: 18, paddingBottom: 14 }, welcomeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }, eyebrow: { color: t.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1.5, marginBottom: 6 }, pageTitle: { color: t.text, fontSize: 25, fontWeight: '900' }, muted: { color: t.muted, fontSize: 12, lineHeight: 18 }, refreshButton: { backgroundColor: t.panel2, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9 }, refreshText: { color: t.accent, fontWeight: '700', fontSize: 12 },
  statsCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', backgroundColor: t.panel, borderWidth: 1, borderColor: t.border, borderRadius: 15, paddingVertical: 18, marginBottom: 9 }, statBox: { alignItems: 'center', flex: 1 }, statValue: { color: t.accent, fontSize: 21, fontWeight: '900' }, statLabel: { color: t.muted, fontSize: 8, letterSpacing: 1, marginTop: 5, fontWeight: '800' }, statDivider: { width: 1, height: 33, backgroundColor: t.border }, footnote: { color: t.muted, fontSize: 10, lineHeight: 15, marginBottom: 18 }, sectionHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 19, marginBottom: 11 }, sectionTitle: { color: t.text, fontSize: 16, fontWeight: '800' }, linkText: { color: t.accent, fontSize: 12, fontWeight: '700' },
  gameCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: t.panel, borderWidth: 1, borderColor: t.border, borderRadius: 12, overflow: 'hidden', marginBottom: 10, minHeight: 76 }, gameImage: { width: 112, height: 65, resizeMode: 'cover', backgroundColor: t.panel2 }, gameDetails: { flex: 1, paddingHorizontal: 11 }, gameTitle: { color: t.text, fontSize: 13, fontWeight: '800', marginBottom: 5 }, chevron: { color: t.muted, fontSize: 22, paddingHorizontal: 12 }, emptyCard: { backgroundColor: t.panel, borderColor: t.border, borderWidth: 1, borderRadius: 14, padding: 18, marginTop: 5 }, emptyTitle: { color: t.text, fontSize: 15, fontWeight: '800', marginBottom: 7 }, primaryButton: { backgroundColor: t.accent, borderRadius: 10, paddingVertical: 13, alignItems: 'center', marginTop: 15 }, primaryButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900' }, quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 }, quickCard: { width: '23%', flexGrow: 1, backgroundColor: t.panel, borderWidth: 1, borderColor: t.border, borderRadius: 11, paddingVertical: 13, alignItems: 'center' }, quickIcon: { color: t.accent, fontSize: 20, marginBottom: 5 }, quickLabel: { color: t.text, fontSize: 10, fontWeight: '700' },
  bottomNav: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 10, paddingBottom: 7, backgroundColor: t.panel, borderTopWidth: 1, borderTopColor: t.border }, navItem: { alignItems: 'center', minWidth: 58 }, navIcon: { color: t.muted, fontSize: 18 }, navLabel: { color: t.muted, fontSize: 10, marginTop: 3 }, navActive: { color: t.accent, fontWeight: '900' },
  featureCard: { backgroundColor: t.panel, borderColor: t.border, borderWidth: 1, borderRadius: 14, padding: 17, marginTop: 16 }, featureIcon: { color: t.accent, fontSize: 27, marginBottom: 8 }, featureTitle: { color: t.text, fontSize: 16, fontWeight: '900', marginBottom: 7 }, actionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 13, borderTopWidth: 1, borderTopColor: t.border, marginTop: 5 }, actionLabel: { color: t.text, fontSize: 13, fontWeight: '600' }, searchInput: { backgroundColor: t.panel, borderWidth: 1, borderColor: t.border, color: t.text, borderRadius: 10, paddingHorizontal: 13, paddingVertical: 11, marginBottom: 10 }, sortRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }, sortButton: { backgroundColor: t.panel2, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8 }, sortText: { color: t.accent, fontSize: 11, fontWeight: '800' },
  modalBackdrop: { flex: 1, backgroundColor: '#0009', flexDirection: 'row', justifyContent: 'flex-end' }, menuPanel: { width: '82%', maxWidth: 360, backgroundColor: t.panel, padding: 18, paddingTop: 22, borderLeftWidth: 1, borderLeftColor: t.border }, menuHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }, menuTitle: { color: t.text, fontSize: 20, fontWeight: '900' }, closeText: { color: t.muted, fontSize: 21, padding: 4 }, menuProfile: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: t.border, marginBottom: 17 }, menuSectionLabel: { color: t.muted, fontSize: 9, fontWeight: '900', letterSpacing: 1.4, marginBottom: 8 }, menuItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: t.border }, menuItemText: { color: t.text, fontSize: 14, fontWeight: '600' },
  modalPage: { flex: 1, backgroundColor: t.bg, paddingHorizontal: 18 }, modalTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: t.border, marginBottom: 15 }, modalTitle: { color: t.text, fontSize: 22, fontWeight: '900' }, fieldLabel: { color: t.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1.1, marginTop: 20, marginBottom: 7 }, fieldInput: { backgroundColor: t.panel, borderWidth: 1, borderColor: t.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, color: t.text, fontSize: 13 }, helper: { color: t.muted, fontSize: 10, lineHeight: 15, marginTop: 7 }, themeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 12 }, themeChoice: { width: '30%', minHeight: 63, borderRadius: 10, borderWidth: 1.5, backgroundColor: t.panel, padding: 9, justifyContent: 'space-between' }, themeDot: { width: 15, height: 15, borderRadius: 8 }, themeName: { color: t.text, fontSize: 11, fontWeight: '800' }, switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: t.border }, fieldText: { color: t.text, fontSize: 13 }, profilePreview: { alignItems: 'center', paddingVertical: 18 }, largeAvatar: { width: 90, height: 90, borderRadius: 45, backgroundColor: t.panel2, marginBottom: 10 }, largeAvatarFallback: { width: 90, height: 90, borderRadius: 45, backgroundColor: t.panel2, borderWidth: 2, borderColor: t.accent, alignItems: 'center', justifyContent: 'center', marginBottom: 10 }, largeAvatarInitial: { color: t.accent, fontSize: 34, fontWeight: '900' }, profilePreviewName: { color: t.text, fontSize: 18, fontWeight: '900', marginBottom: 4 },
}); }
