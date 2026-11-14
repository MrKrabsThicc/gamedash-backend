# GameDash backend: Steam + Xbox

This Node service handles provider sign-in and keeps provider secrets off the mobile app. It requires Node.js 18+.

## Environment variables

Set these as hosting-provider secrets (never commit them):

- `BASE_URL`: public HTTPS URL of this backend, e.g. `https://gamedash-api.example.com`
- `SESSION_SECRET`: long random secret (at least 32 random bytes)
- `APP_INVITE_CODE`: optional shared invite code; set this to make Steam/Xbox sign-in invite-only, then give the code only to your mates
- `STEAM_API_KEY`: Steam Web API key, stored only on the server
- `MICROSOFT_CLIENT_ID`: Microsoft Entra app registration client ID
- `MICROSOFT_CLIENT_SECRET`: Microsoft Entra app secret
- `MICROSOFT_REDIRECT_URI`: exactly `${BASE_URL}/auth/xbox/callback`
- `APP_ORIGIN`: optional CORS origin restriction

Run `npm install && npm start`.

## Microsoft/Xbox one-time setup

1. Register a new app in Microsoft Entra ID.
2. Select personal Microsoft accounts as the supported account type.
3. Add a **Web** redirect URI matching `MICROSOFT_REDIRECT_URI` exactly.
4. Create a client secret and store it as `MICROSOFT_CLIENT_SECRET` on the backend host.
5. Set `MICROSOFT_CLIENT_ID` and deploy/restart the backend.

The sign-in flow follows Microsoft's Xbox services website authentication flow: Microsoft OAuth consent for `xboxlive.signin` and `xboxlive.offline_access`, exchange for an Xbox User Token, then XSTS. Microsoft documents this flow at https://learn.microsoft.com/en-us/gaming/gdk/docs/services/fundamentals/s2s-auth-calls/service-authentication/live-website-authentication.

## Steam setup

Set a valid Steam Web API key in `STEAM_API_KEY`. Steam login uses Steam OpenID, so users enter credentials only on Steam's own sign-in page. Steam's OpenID documentation: https://partner.steamgames.com/doc/features/auth.

## Mobile app setup

In GameDash Settings, enter this backend's HTTPS URL, then use **Sign in with Steam** or **Sign in with Xbox**. The app receives a short-lived handoff into its `gamedash://auth` deep link and stores only its GameDash session token locally.

## Friends-only access

Set `APP_INVITE_CODE` on the backend host to require a shared invite code before either provider sign-in can begin. Each friend enters the code once in GameDash Settings. If the variable is unset, the sign-in endpoints are open to anyone who knows the backend URL. A shared code is a basic gate, not a full user allowlist.

## Important production limitations

- This starter uses an in-memory session store. Restarting the backend invalidates active sign-ins. Before inviting a wider group, replace `sessions` and `pending` in `server.js` with a persistent, encrypted database/Redis store and add rate limiting, CSRF protections, session revocation, and provider token refresh/rotation.
- The Microsoft/Xbox authentication flow is implemented, but access to Xbox profile/title/achievement endpoints depends on the account, service permissions, privacy settings and API availability. Xbox playtime is not reliably exposed through these account endpoints; GameDash intentionally displays no invented playtime.
- Some Xbox API endpoints are service-facing and may reject a third-party application even after successful sign-in. In that case the app can show the signed-in Xbox identity but will report which data is unavailable rather than fabricate it.
- For a private friends-only app, share the app only with people you trust. Do not share backend secrets or your Steam API key.
