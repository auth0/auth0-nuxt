// @vitest-environment node
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, it, expect } from 'vitest';
import { createEvent, deleteCookie, getCookie, parseCookies, setCookie } from 'h3';
import type { H3Event } from 'h3';
import {
  CookieTransactionStore,
  ServerClient,
  StatelessStateStore,
  type StateData,
  type TokenSet,
} from '@auth0/auth0-server-js';
import { NuxtCookieHandler } from './cookie-handler';

// These tests do not mock h3. They run NuxtCookieHandler against the real h3 with an event built from node request and
// response objects, so they show what h3 really does with the Cookie header and the Set-Cookie header.

function createTestEvent(cookieHeader?: string): H3Event {
  const req = new IncomingMessage(new Socket());
  if (cookieHeader !== undefined) {
    req.headers.cookie = cookieHeader;
  }
  return createEvent(req, new ServerResponse(req));
}

function setCookieHeaders(event: H3Event): string[] {
  const value = event.node.res.getHeader('set-cookie');
  return value === undefined ? [] : [value].flat().map(String);
}

// The browser side: keeps the cookies of a response and sends them with the next request.
class Jar {
  readonly #cookies = new Map<string, string>();

  absorb(event: H3Event): void {
    for (const header of setCookieHeaders(event)) {
      const [pair = '', ...attributes] = header.split(';').map((part) => part.trim());
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      if (attributes.some((attribute) => attribute.toLowerCase() === 'max-age=0')) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, pair.slice(separator + 1));
      }
    }
  }

  names(): string[] {
    return [...this.#cookies.keys()];
  }

  nextRequest(): H3Event {
    return createTestEvent([...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; '));
  }
}

describe('NuxtCookieHandler with the real h3', () => {
  const handler = new NuxtCookieHandler();

  it('h3 alone does not see a cookie it wrote to the response (the problem this handler works around)', () => {
    const event = createTestEvent('s=old');

    setCookie(event, 's', 'new');

    expect(getCookie(event, 's')).toBe('old');
  });

  it('getCookie returns the value that setCookie wrote earlier for the same event', () => {
    const event = createTestEvent();

    handler.setCookie('s', 'written', { maxAge: 60 }, { event });

    expect(handler.getCookie('s', { event })).toBe('written');
  });

  it('getCookie returns the written value in place of the value the request carried', () => {
    const event = createTestEvent('s=old; other=x');

    handler.setCookie('s', 'new', undefined, { event });

    expect(handler.getCookie('s', { event })).toBe('new');
    expect(handler.getCookie('other', { event })).toBe('x');
  });

  it('getCookies lists written cookies and lets written values win', () => {
    const event = createTestEvent('s=old; other=x');

    handler.setCookie('s', 'new', undefined, { event });
    handler.setCookie('fresh', 'v', undefined, { event });

    expect(handler.getCookies({ event })).toEqual({ s: 'new', other: 'x', fresh: 'v' });
  });

  it('sends the same Set-Cookie header as h3 setCookie does', () => {
    const options = { maxAge: 3600, httpOnly: true, sameSite: 'lax' as const, path: '/app' };
    const viaHandler = createTestEvent('s=old');
    const viaH3 = createTestEvent('s=old');

    handler.setCookie('s', 'new value', options, { event: viaHandler });
    setCookie(viaH3, 's', 'new value', options);

    expect(setCookieHeaders(viaHandler)).toHaveLength(1);
    expect(setCookieHeaders(viaHandler)).toEqual(setCookieHeaders(viaH3));
  });

  it('getCookie returns undefined after deleteCookie, and the response clears the cookie as h3 does', () => {
    const viaHandler = createTestEvent('s=old');
    const viaH3 = createTestEvent('s=old');

    handler.deleteCookie('s', { event: viaHandler });
    deleteCookie(viaH3, 's');

    expect(handler.getCookie('s', { event: viaHandler })).toBeUndefined();
    expect(setCookieHeaders(viaHandler)).toHaveLength(1);
    expect(setCookieHeaders(viaHandler)).toEqual(setCookieHeaders(viaH3));
  });

  it('getCookies omits a deleted cookie and keeps the others', () => {
    const event = createTestEvent('s=old; other=x');

    handler.deleteCookie('s', { event });

    expect(handler.getCookies({ event })).toEqual({ other: 'x' });
  });

  it('getCookie returns undefined after set then delete, and the value after delete then set', () => {
    const event = createTestEvent('s=old');

    handler.setCookie('s', 'new', undefined, { event });
    handler.deleteCookie('s', { event });
    expect(handler.getCookie('s', { event })).toBeUndefined();
    expect(handler.getCookies({ event })).toEqual({});

    handler.setCookie('s', 'again', undefined, { event });
    expect(handler.getCookie('s', { event })).toBe('again');
    expect(handler.getCookies({ event })).toEqual({ s: 'again' });
  });

  it('deleteCookie of a name that was never set is harmless', () => {
    const event = createTestEvent('other=x');

    expect(() => handler.deleteCookie('never-set', { event })).not.toThrow();

    expect(handler.getCookie('never-set', { event })).toBeUndefined();
    expect(handler.getCookies({ event })).toEqual({ other: 'x' });
    expect(handler.getCookie('other', { event })).toBe('x');
  });

  it('two events do not share state', () => {
    const eventA = createTestEvent('s=from-request');
    const eventB = createTestEvent('s=from-request');

    handler.setCookie('s', 'written-on-a', undefined, { event: eventA });
    handler.setCookie('only-a', 'v', undefined, { event: eventA });
    handler.deleteCookie('gone-on-a', { event: eventA });

    expect(handler.getCookie('s', { event: eventB })).toBe('from-request');
    expect(handler.getCookies({ event: eventB })).toEqual({ s: 'from-request' });
    expect(setCookieHeaders(eventB)).toEqual([]);

    handler.deleteCookie('s', { event: eventB });

    expect(handler.getCookie('s', { event: eventA })).toBe('written-on-a');
    expect(handler.getCookies({ event: eventA })).toEqual({ s: 'written-on-a', 'only-a': 'v' });
  });

  it('a new handler instance sees the writes of the same event', () => {
    // useAuth0 builds one NuxtCookieHandler for the transaction store and another one for the state store.
    const event = createTestEvent();

    new NuxtCookieHandler().setCookie('s', 'written', undefined, { event });

    expect(new NuxtCookieHandler().getCookie('s', { event })).toBe('written');
  });

  it('reads back exactly what the next request will carry, also for values h3 has to encode', () => {
    const value = 'a b;c=d%e"féü,g';
    const event = createTestEvent();
    const jar = new Jar();

    handler.setCookie('s', value, undefined, { event });
    jar.absorb(event);

    expect(handler.getCookie('s', { event })).toBe(value);
    expect(handler.getCookie('s', { event: jar.nextRequest() })).toBe(value);
  });

  it('getCookies returns a copy that the caller can change without changing the overlay', () => {
    const event = createTestEvent('s=old');

    handler.setCookie('s', 'new', undefined, { event });
    const first = handler.getCookies({ event });
    first.s = 'tampered';
    delete first.s;
    first.extra = 'x';

    expect(handler.getCookies({ event })).toEqual({ s: 'new' });
    expect(handler.getCookie('s', { event })).toBe('new');
  });

  it('a cookie named __proto__ in the request does not pollute anything', () => {
    const event = createTestEvent('__proto__=polluted; constructor=also; s=old');

    handler.setCookie('s', 'new', undefined, { event });
    const cookies = handler.getCookies({ event });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(cookies).sort()).toEqual(['__proto__', 'constructor', 's']);
    expect(cookies.s).toBe('new');
    // Same names, as h3 itself returns them.
    expect(Object.keys(parseCookies(event)).sort()).toEqual(['__proto__', 'constructor', 's']);
  });

  it('a cookie named __proto__ that the request did not carry is returned by getCookie and getCookies alike', () => {
    const event = createTestEvent('s=old');

    handler.setCookie('__proto__', 'written', undefined, { event });

    expect(handler.getCookie('__proto__', { event })).toBe('written');
    expect(Object.keys(handler.getCookies({ event })).sort()).toEqual(['__proto__', 's']);
    expect(Object.getPrototypeOf(handler.getCookies({ event }))).toBeNull();
    expect(({} as Record<string, unknown>).written).toBeUndefined();
  });

  it('a Proxy around the event and the event itself share what was written (Nuxt can hand out either)', () => {
    const event = createTestEvent('s=old');
    const portable = new Proxy(event, {});

    handler.setCookie('s', 'written-via-proxy', undefined, { event: portable });
    expect(handler.getCookie('s', { event })).toBe('written-via-proxy');

    handler.setCookie('s', 'written-via-event', undefined, { event });
    expect(handler.getCookie('s', { event: portable })).toBe('written-via-event');
    expect(handler.getCookies({ event: portable })).toEqual({ s: 'written-via-event' });

    handler.deleteCookie('s', { event: portable });
    expect(handler.getCookie('s', { event })).toBeUndefined();
  });

  it('still throws without an event', () => {
    expect(() => handler.getCookie('s', undefined)).toThrow('Store options with an event are required to get a cookie.');
    expect(() => handler.getCookies(undefined)).toThrow('Store options with an event are required to get cookies.');
    expect(() => handler.setCookie('s', 'v', undefined, undefined)).toThrow(
      'Store options with an event are required to set a cookie.'
    );
    expect(() => handler.deleteCookie('s', undefined)).toThrow(
      'Store options with an event are required to delete a cookie.'
    );
  });

  describe('with the stores of the SDK', () => {
    const DOMAIN = 'auth0.example.test';
    const SECRET = 'a-session-secret-of-at-least-32-characters-long';
    const IDENTIFIER = '__a0_session';
    const store = new StatelessStateStore({ secret: SECRET }, handler);

    function stateWith(refreshToken: string, tokenSets: TokenSet[] = []): StateData {
      return {
        user: { sub: 'user-1' },
        idToken: undefined,
        refreshToken,
        tokenSets,
        domain: DOMAIN,
        internal: { sid: 'sid-1', createdAt: Math.floor(Date.now() / 1000) },
      };
    }

    // The session the browser holds before the request under test.
    async function browserWithSession(refreshToken: string, tokenSets: TokenSet[] = []): Promise<Jar> {
      const jar = new Jar();
      const event = createTestEvent();
      await store.set(IDENTIFIER, stateWith(refreshToken, tokenSets), false, { event });
      jar.absorb(event);
      return jar;
    }

    async function readSession(event: H3Event): Promise<StateData> {
      const state = await store.get(IDENTIFIER, { event });
      if (!state) {
        throw new Error('Expected a session in the cookies.');
      }
      return state;
    }

    it('a second read in the same request sees the save of the first (refresh token rotation)', async () => {
      const jar = await browserWithSession('RT0');
      const event = jar.nextRequest();

      const first = await readSession(event);
      expect(first.refreshToken).toBe('RT0');
      await store.set(IDENTIFIER, { ...first, refreshToken: 'RT1' }, false, { event });

      const second = await readSession(event);
      expect(second.refreshToken).toBe('RT1');

      await store.set(IDENTIFIER, { ...second, refreshToken: 'RT2' }, false, { event });
      jar.absorb(event);
      expect((await readSession(jar.nextRequest())).refreshToken).toBe('RT2');
    });

    it('a session that shrinks inside one request leaves no stale chunk, and the next request reads it', async () => {
      const jar = await browserWithSession('x'.repeat(9000));
      expect(jar.names().length).toBeGreaterThan(2);

      const event = jar.nextRequest();
      await store.set(IDENTIFIER, stateWith('small'), false, { event });

      expect((await readSession(event)).refreshToken).toBe('small');

      jar.absorb(event);
      expect(jar.names()).toEqual([`${IDENTIFIER}.0`]);
      expect((await readSession(jar.nextRequest())).refreshToken).toBe('small');
    });

    it('a session that grows inside one request is readable in the same request and in the next', async () => {
      const jar = await browserWithSession('small');
      expect(jar.names()).toEqual([`${IDENTIFIER}.0`]);

      const event = jar.nextRequest();
      await store.set(IDENTIFIER, stateWith('x'.repeat(9000)), false, { event });

      expect((await readSession(event)).refreshToken).toBe('x'.repeat(9000));

      jar.absorb(event);
      expect(jar.names().length).toBeGreaterThan(2);
      expect((await readSession(jar.nextRequest())).refreshToken).toBe('x'.repeat(9000));
    });

    it('delete removes the session for later reads in the same request', async () => {
      const jar = await browserWithSession('x'.repeat(9000));
      const event = jar.nextRequest();

      await store.delete(IDENTIFIER, { event });

      expect(await store.get(IDENTIFIER, { event })).toBeUndefined();

      jar.absorb(event);
      expect(jar.names()).toEqual([]);
    });

    it('a session past its absolute ceiling is cleared for later reads in the same request', async () => {
      // The store writes it with `maxAge: 0`, which is how a cookie is asked to go away.
      const event = createTestEvent();
      const jar = new Jar();

      const expired = { ...stateWith('RT0'), sessionExpiresAt: Math.floor(Date.now() / 1000) - 60 };
      await store.set(IDENTIFIER, expired, false, { event });

      expect(await store.get(IDENTIFIER, { event })).toBeUndefined();
      jar.absorb(event);
      expect(jar.names()).toEqual([]);
    });

    it('two requests do not see each other (no state leaks between events)', async () => {
      const jar = await browserWithSession('RT0');
      const eventA = jar.nextRequest();
      const eventB = jar.nextRequest();

      await store.set(IDENTIFIER, stateWith('RT1'), false, { event: eventA });

      expect((await readSession(eventA)).refreshToken).toBe('RT1');
      expect((await readSession(eventB)).refreshToken).toBe('RT0');
    });

    describe('through ServerClient', () => {
      // An authorization server with refresh token rotation on and no leeway: every refresh token works once.
      function fakeAuthorizationServer() {
        const presented: string[] = [];
        let current = 'RT0';
        let issued = 0;

        const customFetch: typeof fetch = async (input, init) => {
          const request = new Request(input, init);
          const { pathname } = new URL(request.url);

          if (pathname === '/.well-known/openid-configuration') {
            return Response.json({
              issuer: `https://${DOMAIN}/`,
              authorization_endpoint: `https://${DOMAIN}/authorize`,
              token_endpoint: `https://${DOMAIN}/oauth/token`,
              jwks_uri: `https://${DOMAIN}/.well-known/jwks.json`,
            });
          }
          if (pathname === '/oauth/token') {
            const refreshToken = new URLSearchParams(await request.text()).get('refresh_token') ?? '';
            presented.push(refreshToken);
            if (refreshToken !== current) {
              return Response.json(
                { error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.' },
                { status: 403 }
              );
            }
            current = `RT${++issued}`;
            return Response.json({
              access_token: `AT-${issued}`,
              token_type: 'Bearer',
              expires_in: 3600,
              refresh_token: current,
              scope: 'read',
            });
          }
          return new Response('not found', { status: 404 });
        };

        return { customFetch, presented };
      }

      function createClient(customFetch: typeof fetch) {
        return new ServerClient({
          domain: DOMAIN,
          clientId: 'client-id',
          clientSecret: 'client-secret',
          authorizationParams: { redirect_uri: 'https://app.example.test/auth/callback' },
          transactionStore: new CookieTransactionStore({ secret: SECRET }, handler),
          stateStore: store,
          customFetch,
        });
      }

      const expired = (audience: string): TokenSet => ({
        audience,
        accessToken: `AT-login-${audience}`,
        expiresAt: Math.floor(Date.now() / 1000) - 10,
        scope: 'read',
      });

      it('getAccessToken twice in one request refreshes once and keeps the rotated refresh token', async () => {
        const server = fakeAuthorizationServer();
        const client = createClient(server.customFetch);
        const jar = await browserWithSession('RT0', [expired('default')]);
        const event = jar.nextRequest();

        const first = await client.getAccessToken({ event });
        const second = await client.getAccessToken({ event });

        expect(server.presented).toEqual(['RT0']);
        expect(second.accessToken).toBe(first.accessToken);

        jar.absorb(event);
        expect((await readSession(jar.nextRequest())).refreshToken).toBe('RT1');
      });

      it('two audiences in one request use the refresh token of the first call for the second', async () => {
        const server = fakeAuthorizationServer();
        const client = createClient(server.customFetch);
        const jar = await browserWithSession('RT0', [expired('api-a'), expired('api-b')]);
        const event = jar.nextRequest();

        await client.getAccessToken({ audience: 'api-a' }, { event });
        await client.getAccessToken({ audience: 'api-b' }, { event });

        expect(server.presented).toEqual(['RT0', 'RT1']);

        jar.absorb(event);
        const session = await readSession(jar.nextRequest());
        expect(session.refreshToken).toBe('RT2');
        expect(session.tokenSets.map((tokenSet) => tokenSet.audience).sort()).toEqual(['api-a', 'api-b']);
      });

      it('a request that carries the same session does not see the refresh of another request', async () => {
        const server = fakeAuthorizationServer();
        const client = createClient(server.customFetch);
        const jar = await browserWithSession('RT0', [expired('default')]);
        const eventA = jar.nextRequest();
        const eventB = jar.nextRequest();

        await client.getAccessToken({ event: eventA });

        // Event B still holds RT0 and, with rotation on, the server rejects it: B must not borrow A's refresh.
        await expect(client.getAccessToken({ event: eventB })).rejects.toThrow();
        expect(server.presented).toEqual(['RT0', 'RT0']);
      });
    });
  });
});
