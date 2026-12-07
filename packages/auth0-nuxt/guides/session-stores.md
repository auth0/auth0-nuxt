# Session stores

By default the SDK keeps the whole session in encrypted cookies (a *stateless* session), and you configure
nothing. A *stateful* session keeps the session in a store you provide and puts only an encrypted identifier in the
cookie. The [Stateful Sessions section of EXAMPLES.md](../EXAMPLES.md#configuring-stateful-sessions) shows the
configuration; this guide adds what you need to make a store correct.

## When to switch

| Stateless (default) | Stateful |
|---|---|
| No infrastructure, scales horizontally | Needs a store that every server instance can reach |
| The session is split into cookie chunks of 3072 characters each, so a large session means many cookies | The cookie holds an identifier only, so session size stops mattering |
| You cannot end a session from the server | You can delete a session, which back-channel logout relies on |

Switch when sessions get large (many tokens or claims), when you need to revoke sessions, or when you need
back-channel logout.

## Configure it

Point the module at a file whose default export returns your store:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: [['@auth0/auth0-nuxt', { sessionStoreFactoryPath: '~/server/utils/session-store-factory.ts' }]],
});
```

Switching changes where sessions live: stateless sessions use the cookies `<name>.0`, `<name>.1`, … and stateful
sessions use a single `<name>` cookie. Existing sessions are not read after the switch, so expect signed-in users to
log in again.

## What the SDK asks of your store

The store implements four methods: `get`, `set`, `delete` and `deleteByLogoutToken`. Four facts decide whether your
implementation is correct, and each comes from how the SDK calls it:

1. **The key is a random identifier the SDK generates** (32 hex characters). It is not the user's `sub` and not
   the `sid` claim. The SDK keeps it in the encrypted session cookie.
2. **`set` is called again with the same key** when the session is updated, for example when an access token is
   refreshed. It must overwrite. A new login is different: the SDK calls `delete` for the old key and writes the
   session under a new one.
3. **The SDK never deletes expired entries.** The cookie expires on its own, but the stored entry stays until you
   remove it. Give entries a time to live.
4. **`get` returns `undefined` for a missing key**, not `null`. Stores such as Redis return `null`, so map it.

The session data you store is a `StateData`: the `user` claims, the `idToken`, `refreshToken`, `tokenSets` and an
`internal` object with `sid` (the Auth0 session id) and `createdAt`.

## A store that supports back-channel logout

This store uses Nitro's storage layer (unstorage), so the same code works for any driver. It keeps a second entry
that maps the Auth0 `sid` to the SDK's key, which is what back-channel logout needs.

```ts
// server/utils/session-store-factory.ts
import type { SessionStore, StateData } from '@auth0/auth0-nuxt';
import type { Storage } from 'unstorage';

// Match `sessionConfiguration.absoluteDuration`, which is 3 days unless you set it.
const TTL_SECONDS = 60 * 60 * 24 * 3;

export class SidIndexedSessionStore implements SessionStore {
  readonly #storage: Storage<StateData | string>;

  constructor(storage: Storage<StateData | string>) {
    this.#storage = storage;
  }

  async set(identifier: string, stateData: StateData): Promise<void> {
    await this.#storage.setItem(`session:${identifier}`, stateData, { ttl: TTL_SECONDS });

    // The Auth0 `sid` claim is not the key, so remember which key holds it.
    if (stateData.internal.sid) {
      await this.#storage.setItem(`sid:${stateData.internal.sid}`, identifier, { ttl: TTL_SECONDS });
    }
  }

  async get(identifier: string): Promise<StateData | undefined> {
    return ((await this.#storage.getItem(`session:${identifier}`)) as StateData | null) ?? undefined;
  }

  async delete(identifier: string): Promise<void> {
    const stateData = await this.get(identifier);

    if (stateData?.internal.sid) {
      await this.#storage.removeItem(`sid:${stateData.internal.sid}`);
    }

    await this.#storage.removeItem(`session:${identifier}`);
  }

  async deleteByLogoutToken(claims: { sid?: string; sub?: string }): Promise<void> {
    if (!claims.sid) {
      return;
    }

    const identifier = (await this.#storage.getItem(`sid:${claims.sid}`)) as string | null;

    if (identifier) {
      await this.delete(identifier);
    }
  }
}

export default function getSessionStoreInstance() {
  return new SidIndexedSessionStore(useStorage<StateData | string>('redis'));
}
```

Configure the storage driver in `nuxt.config.ts`. This example uses Redis:

```ts
export default defineNuxtConfig({
  nitro: {
    storage: {
      redis: { driver: 'redis', host: '127.0.0.1', port: 6379 },
    },
  },
});
```

The `ttl` option is in seconds. The Redis driver applies it per item (or from a driver-level `ttl`); check that the
driver you pick supports expiry, and add your own cleanup if it does not (a scheduled delete of rows past their
expiry, for a SQL table).

## Back-channel logout

Back-channel logout lets Auth0 tell your app that a session ended elsewhere. Auth0 sends a `logout_token` to
`POST /auth/backchannel-logout` (the route the module mounts), the SDK verifies it, and calls your store's
`deleteByLogoutToken(claims)`. Configure the logout URL in your Auth0 application: see
[Back-Channel Logout](https://auth0.com/docs/authenticate/login/logout/back-channel-logout). Auth0 must be able to
reach the route, so it needs a public URL.

The claims you receive are `{ sid?, sub?, iss? }`, and both `sid` and `sub` are optional in the SDK's type.

- Do **not** delete by `claims.sid` directly, as in `await this.delete(claims.sid)`. The store key is a random
  identifier, so that deletes nothing and the user stays signed in.
- Look the key up through an index you wrote in `set`, as the store above does with `sid:<sid>`.
- If a token can carry only `sub` and you must end all of that user's sessions, keep a second index from `sub` to
  the keys, written the same way.

## Other databases

Any store works if it follows the four facts above. For a SQL table, use columns for the key, the JSON session,
the `sid` and an expiry time, index `sid` and the expiry, filter `get` on the expiry, and delete expired rows on a
schedule (a Nitro scheduled task works). For MongoDB, create a TTL index on the expiry field and an index on `sid`.
Use a connection pool and read credentials from environment variables.

## Test your store

Before relying on it, check the behaviours the SDK depends on:

- `get` returns `undefined` for a key that was never set, and for one that was deleted.
- `set` called twice with the same key keeps one entry with the latest data.
- `deleteByLogoutToken({ sid })` removes the session that was stored with `internal.sid === sid`, and does nothing
  for an unknown `sid`.
- An entry expires after its time to live.
