# Recipes

Short, checked answers to things the README does not cover. For the login, logout, route protection, SSR user and
access token basics, start with the [README](../README.md).

## Log in to an organization

The mounted `/auth/login` route reads only `returnTo`. A link like `/auth/login?organization=acme` does **not**
start an organization login. Write your own login route and pass the organization to `startInteractiveLogin`:

```ts
// server/routes/auth/org-login.get.ts
const knownOrganizations = new Set(['acme', 'globex']); // your own list, or a lookup

export default defineEventHandler(async (event) => {
  const { organization, returnTo } = getQuery<{ organization?: string; returnTo?: string }>(event);

  if (!organization || !knownOrganizations.has(organization)) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown organization' });
  }

  // Accept only a path on this site, never a full URL.
  const safeReturnTo = returnTo?.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';

  const authorizationUrl = await useAuth0(event).startInteractiveLogin({
    organization, // an organization ID (`org_…`) or its name
    appState: { returnTo: safeReturnTo },
  });

  return sendRedirect(event, authorizationUrl.href);
});
```

Keep the mounted callback route. When the login started with an organization, the SDK checks the organization claim
of the returned ID token against it, and rejects the login if it is missing or different. Do not let the browser pick
any organization name without checking it against your own data. To set up organizations in your tenant, see
[Organizations](https://auth0.com/docs/manage-users/organizations).

## Call an API with the user's access token

Set `audience` in `runtimeConfig.auth0` (or `NUXT_AUTH0_AUDIENCE`) to your API identifier, then read the token on the
server:

```ts
// server/api/orders.get.ts
export default defineEventHandler(async (event) => {
  const auth0 = useAuth0(event);

  try {
    const { accessToken } = await auth0.getAccessToken();

    return await $fetch('https://api.example.com/orders', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (error) {
    if (error instanceof Error && ['MissingSessionError', 'SessionExpiredError'].includes(error.name)) {
      throw createError({ statusCode: 401, statusMessage: 'Sign in again' });
    }

    throw error;
  }
});
```

- Call it from server code only. The access token must not be sent to the browser; proxy the call as above.
- The SDK renews an expired access token with the refresh token. The default scopes include `offline_access`, so a
  refresh token is requested at login. When the access token has expired and there is no refresh token, the call
  fails and the user has to sign in again. Treat any failure from `getAccessToken()` that you cannot recover from as
  "ask the user to sign in again", and answer `401` so the client can send them to `/auth/login`.
- `error.name` is the check shown above because the SDK does not re-export its error classes. They come from
  `@auth0/auth0-server-js`, which is a dependency of this package.
- To call a third-party API through a connection (for example Google), use `getAccessTokenForConnection`.

## Keep your own data next to the session

`useAuth0(event)` has no method that updates the session, so setting properties on the object `getSession()`
returns does not save them. Keep app state (for example "this admin is acting as another user") in your own
storage, keyed by `user.sub`, and read it in your handlers.

## Show the user

See [Displaying the user](../README.md#displaying-the-user) in the README. `useUser()` returns a ref that is `undefined`
when signed out and holds the ID token claims (`name`, `email`, `picture`, `sub`, …) when signed in. It is for display
only: authorize on the server ([Route protection](./route-protection.md)).

## Cached pages and the user

A page served from a shared cache can leak the signed-in user's claims to the next visitor, because the user is
written into the server-rendered HTML. Opt such routes out with `auth0: { ssrUser: false }`
([README section 5](../README.md#5-controlling-the-ssr-user-write)). Remember that this also changes how you protect
those routes: see [Route protection](./route-protection.md#routes-that-opt-out-of-the-ssr-user).
