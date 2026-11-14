# GameDash

Expo / React Native multi-platform gaming dashboard.

## Run the app

1. Install mobile dependencies with `npm install`.
2. Start Expo with `npm start`.
3. Deploy the backend in `backend/` using the instructions in `backend/README.md`.
4. In GameDash Settings, enter the backend's public HTTPS URL.
5. Sign in separately with Steam and/or Xbox. Both platforms can be linked to the same app installation; each provider has its own independent sign-in token.

## Included

- Steam OpenID sign-in (Steam handles the password screen).
- Microsoft OAuth and Xbox User Token/XSTS sign-in.
- Separate Steam and Xbox sessions can be linked simultaneously.
- Optional friends-only invite code enforced by the backend.
- Server-side Steam Web API calls; no provider API keys are embedded in the app.
- Best-effort Xbox profile, title history and achievement data where Xbox services permit access.
- Honest playtime reporting: Xbox playtime is marked unavailable where the service does not return a reliable value.
- Custom profile name/avatar, five themes, menu shortcuts, settings and local preference persistence.
- Steam and Xbox game links and store entry points.

## Important

The backend starter stores sessions in memory, so a backend restart signs users out. It is suitable for development/testing, not a hardened public service. Before distributing widely, replace the in-memory session store with persistent encrypted storage, add rate limiting and monitoring, and review the Xbox data endpoints against your Microsoft developer permissions. Xbox sign-in can succeed while some Xbox profile/history/achievement endpoints remain unavailable due to account privacy or service access restrictions.

The Steam API key previously present in the original client source should be revoked and replaced. Store the replacement only as the backend's `STEAM_API_KEY` secret.
