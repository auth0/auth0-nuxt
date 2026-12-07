# Protecting routes

The README shows the basic route middleware and server middleware ([section 4](../README.md#4-protecting-routes)).
This guide covers what that leaves out: API endpoints, roles and permissions, and routes that opt out of the SSR user.

## Which check goes where

| What you protect | Check with | Why |
|---|---|---|
| A page, for client-side navigation | Route middleware reading `useUser()` | Fast redirect, no round trip. **Not a security boundary**: the user can change client state |
| A page, on first load (SSR) | Server middleware calling `useAuth0(event).getSession()` | Runs before the page renders and cannot be skipped by the browser |
| A server route or API endpoint | `useAuth0(event).getSession()` inside the handler or in server middleware | The only check that counts for data |

Use server checks for anything that matters. Add the route middleware only for the better navigation experience.
Both checks read the session cookie. They do not validate a bearer token, so they do not protect an API that other
clients call with `Authorization: Bearer …`.

## Redirect pages, reject API calls

A page sends the user to log in. An API endpoint answers `401`, because a `fetch` cannot follow a login redirect.

```ts
// server/utils/require-session.ts
import type { H3Event } from 'h3';

export async function requireSession(event: H3Event) {
  const session = await useAuth0(event).getSession();

  if (!session) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' });
  }

  return session;
}
```

```ts
// server/api/invoices.get.ts
export default defineEventHandler(async (event) => {
  await requireSession(event);
  return { invoices: [] };
});
```

Server middleware in `server/middleware/` runs for every request that reaches the server, including the SDK's own
`/auth/*` routes. Guard only the paths you mean to, and never the login or callback route, or the user can never
sign in:

```ts
// server/middleware/protect.ts
const protectedPrefixes = ['/dashboard', '/settings'];

export default defineEventHandler(async (event) => {
  const { pathname, search } = getRequestURL(event);

  if (!protectedPrefixes.some((prefix) => pathname.startsWith(prefix))) {
    return;
  }

  if (!(await useAuth0(event).getSession())) {
    return sendRedirect(event, `/auth/login?returnTo=${encodeURIComponent(pathname + search)}`);
  }
});
```

To protect every API route except a few public ones, guard `/api/` in the same way and keep an explicit allow-list
(for example `/api/health`) that returns early. Prefer the allow-list over a deny-list: a new route is then
protected by default.

The mounted login route only accepts a `returnTo` on the same origin as `appBaseUrl`; anything else sends the user
to `appBaseUrl` after login, so passing `returnTo` through it is safe. A login route you write yourself must do
the same same-origin check, because the SDK does not export its helper.

## Roles and permissions

`useUser()` and `getUser()` return the claims of the ID token. Roles and permissions only appear there if your
tenant puts them in the ID token, typically with an [Auth0 Action](https://auth0.com/docs/customize/actions)
that adds a custom claim. Auth0 recommends namespacing custom claims
([Create custom claims](https://auth0.com/docs/secure/tokens/json-web-tokens/create-custom-claims)). Do not assume
a claim exists: check which claim names your tenant actually emits. The examples use `https://my-app.com/roles`
as a placeholder.

```ts
// server/utils/require-role.ts
import type { H3Event } from 'h3';

export async function requireRole(event: H3Event, role: string) {
  const user = await useAuth0(event).getUser();

  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' });
  }

  const roles = (user['https://my-app.com/roles'] as string[] | undefined) ?? [];

  if (!roles.includes(role)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' });
  }

  return user;
}
```

The same shape works for permissions: swap the claim name and the error message. `401` means "not signed in",
`403` means "signed in but not allowed", so keep them distinct.

For a better navigation experience, repeat the role check in a route middleware that reads `useUser()`, and
redirect to a page you own (such as `/forbidden`). Treat it as a convenience only.

## Routes that opt out of the SSR user

By default the SDK writes the signed-in user into the server-rendered page so `useUser()` is filled on first
paint. A route can opt out with `auth0: { ssrUser: false }` (for example because a CDN caches its HTML). See
[README section 5](../README.md#5-controlling-the-ssr-user-write).

On such a route there is deliberately **no user during SSR**. A route middleware that redirects when
`useUser().value` is empty then redirects every visitor, signed in or not. Auth0 sends the user back to the same
route, and the loop starts.

Protect these routes with server middleware like the one above. It reads the session from the H3 event, which
`ssrUser` does not affect.

## Common mistakes

| Mistake | Fix |
|---|---|
| Protecting only with `definePageMeta({ middleware: ['auth'] })` | Add a server check. The route middleware does not protect the data behind it |
| Reading a role from `useUser()` to authorize an API call | Read it server-side with `useAuth0(event).getUser()` |
| Returning `sendRedirect` to `/auth/login` from an API route | Throw `401` so the caller can handle it |
| Guarding `/auth/*` in server middleware | Exclude the SDK's routes, or the login flow cannot complete |
| Forgetting `encodeURIComponent` on `returnTo` when the path has a query string | Encode it, or the query string is lost |
