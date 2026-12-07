# Integrating `@auth0/auth0-nuxt`

This is the entry point for anyone integrating the SDK, human or AI coding agent. Read it first: it lists
what goes wrong most often and tells you which guide to open for the rest. Setup, routes and the basic
login/logout/protect flow are in the [README](./README.md), so this file does not repeat them.

## What this SDK is

- A Nuxt module for **server-side** authentication. Login, callback and session reads run in Nitro server
  routes, and the session lives in an encrypted cookie (or in a store you provide). Tokens stay on the server.
- It needs the Nitro server at runtime. A purely static site (`nuxt generate` with nothing serving the
  `/auth/*` routes) has nothing to run the login flow.
- It is built and tested against Nuxt 4 and requires Node.js 20 LTS or newer (see `devDependencies` in
  `package.json` and the README).
- For a client-side SPA without a server, use [`@auth0/auth0-vue`](https://github.com/auth0/auth0-vue) instead.

## Mistakes that cost the most time

| Mistake | What to do instead |
|---|---|
| Installing `@auth0/auth0-vue` or `@auth0/auth0-spa-js` in a Nuxt app | Install `@auth0/auth0-nuxt` and add it to `modules` |
| Creating the Auth0 application as a *Single Page Application* | Use a **Regular Web Application**; the SDK authenticates with a client secret |
| Prefixing environment variables with `VITE_` or `VUE_APP_` | Use `NUXT_AUTH0_DOMAIN`, `NUXT_AUTH0_CLIENT_ID`, `NUXT_AUTH0_CLIENT_SECRET`, `NUXT_AUTH0_SESSION_SECRET`, `NUXT_AUTH0_APP_BASE_URL` (and `NUXT_AUTH0_AUDIENCE`) |
| Setting only environment variables and not declaring the keys in `runtimeConfig.auth0` | Nuxt only overrides keys declared in `nuxt.config` ([Nuxt runtime config](https://nuxt.com/docs/4.x/guide/going-further/runtime-config)). Declare every key; empty strings are fine when the value comes from the environment |
| Not registering the callback and logout URLs in the Auth0 Dashboard | Add `<appBaseUrl>/auth/callback` to **Allowed Callback URLs** and `<appBaseUrl>` to **Allowed Logout URLs** (adjust if you changed `routes`) |
| A short or guessable session secret | Generate one with `openssl rand -hex 64` and keep it out of source control |
| Using `useUser()` to decide who may see data | `useUser()` is for displaying the user. Enforce access on the server with `useAuth0(event).getSession()` |
| Protecting a route with the `useUser()` route middleware after setting `ssrUser: false` for it | This redirects in an endless loop. Use server middleware instead. See the [route protection guide](./guides/route-protection.md#routes-that-opt-out-of-the-ssr-user) |
| Calling `useAuth0()` in a component, plugin or route middleware | It is server-only and needs the H3 event: `useAuth0(event)` in a server route, server middleware or Nitro plugin |
| Linking to `/auth/login?organization=…` expecting an organization login | The mounted login route only reads `returnTo`. Start the login yourself with `startInteractiveLogin`. See the [recipes guide](./guides/recipes.md#log-in-to-an-organization) |
| Writing a session store that deletes by the `sid` claim on back-channel logout | The store key is a random identifier, not the `sid` claim. See the [session stores guide](./guides/session-stores.md#back-channel-logout) |

## Guides

Open the one that matches your task. Each guide stands on its own.

| Guide | Read it when you need to |
|---|---|
| [Route protection](./guides/route-protection.md) | Guard pages, server routes or API endpoints; check roles or permissions; handle 401 and 403; protect routes that opt out of the SSR user |
| [Session stores](./guides/session-stores.md) | Move from cookie sessions to a stateful session store (Redis, MongoDB, PostgreSQL); implement back-channel logout; expire stored sessions |
| [Recipes](./guides/recipes.md) | Log in to an organization, call an API with an access token and handle its errors, keep your own data next to the session, show the user |
| [Examples](./EXAMPLES.md) | See configuration, stateful sessions, SSR user control, and the passkey login and signup flow in full |

For the full method list and option types, read the type declarations in this package (`dist/types.d.mts`).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Auth0 configuration error: Domain is required` (or Client ID, Client Secret, App Base URL, Session Secret) at startup | The value is empty at runtime. Check the `NUXT_AUTH0_` name, where your `.env` file is, and that the key is declared in `runtimeConfig.auth0` |
| ``The `useAuth0` composable should only be used on the server.`` | You called `useAuth0` from client code. Move the call into a server route or server middleware |
| `useAuth0() can not be called without passing an H3Event instance.` | Pass the event: `useAuth0(event)` |
| Auth0 shows a callback URL mismatch | The Allowed Callback URLs entry must equal `appBaseUrl` plus the callback route (`/auth/callback` by default) |
| `useUser()` is empty on a route that opted out of the SSR user, or after setting `mountRoutes: false` | The browser fills it from the profile route. Mount that handler yourself, or set `hydrateUser: false` if you do not need it. See [README section 5](./README.md#5-controlling-the-ssr-user-write) |
| Session cookies grow too large or you need server-side revocation | Use a stateful session store: see the [session stores guide](./guides/session-stores.md) |
| Signed-in users see each other's data on a cached page | The user is serialized into the server-rendered HTML. Opt cached routes out with `auth0: { ssrUser: false }`. See [README section 5](./README.md#5-controlling-the-ssr-user-write) |
