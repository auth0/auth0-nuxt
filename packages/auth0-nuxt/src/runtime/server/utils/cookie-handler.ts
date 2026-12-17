import type { CookieHandler, CookieSerializeOptions } from '@auth0/auth0-server-js';
import { setCookie, deleteCookie, getCookie, parseCookies } from 'h3';
import type { H3Event } from 'h3';
import type { StoreOptions } from '~/src/types';

/**
 * What this request has written so far: the value, or `null` for a deleted cookie.
 * h3 parses the `Cookie` request header again on every read, so there is no cookie object to update, and a cookie
 * written to the response would stay invisible to a later read in the same request. The key is the Node response of
 * the event, because the overlay mirrors the Set-Cookie headers that are written to it. Nuxt can hand a handler a
 * Proxy around the h3 event, and the Proxy and the event it wraps share one response, so both see the same entries.
 * The entries end with the request and cannot leak into another one.
 */
const overlays = new WeakMap<object, Map<string, string | null>>();

function record(event: H3Event, name: string, value: string | null): void {
  let overlay = overlays.get(event.node.res);
  if (!overlay) {
    overlay = new Map();
    overlays.set(event.node.res, overlay);
  }
  overlay.set(name, value);
}

/**
 * A Nuxt-specific implementation of the CookieHandler interface.
 * This class provides methods to set, get, and delete cookies in a Nuxt application.
 * It uses the H3 event context to manage cookies effectively with enhanced security.
 * A read returns what an earlier write of the same event set, as the stores of the SDK expect.
 */
export class NuxtCookieHandler implements CookieHandler<StoreOptions> {
  /**
   * Sets a cookie with the given name and value.
   * @param name The name of the cookie to set.
   * @param value The value of the cookie to set.
   * @param options The options for the cookie, such as expiration, path, domain, etc.
   * @param storeOptions The options for the store, which must include an H3Event context.
   * @throws Will throw an error if storeOptions does not include an event.
   */
  setCookie(name: string, value: string, options?: CookieSerializeOptions, storeOptions?: StoreOptions): void {
    if (!storeOptions?.event) {
      throw new Error('Store options with an event are required to set a cookie.');
    }

    setCookie(storeOptions.event, name, value, options);
    // `maxAge: 0` is how a store asks to clear a cookie, and the browser drops it, so a later read must not find it.
    record(storeOptions.event, name, options?.maxAge != null && options.maxAge <= 0 ? null : value);
  }

  /**
   * Retrieves the value of a cookie by its name.
   * @param name The name of the cookie to retrieve.
   * @param storeOptions The options for the store, which must include an H3Event context.
   * @returns The value of the cookie if it exists, or undefined if it does not.
   * @throws Will throw an error if storeOptions does not include an event.
   */
  getCookie(name: string, storeOptions?: StoreOptions): string | undefined {
    if (!storeOptions?.event) {
      throw new Error('Store options with an event are required to get a cookie.');
    }

    const overlay = overlays.get(storeOptions.event.node.res);
    if (overlay?.has(name)) {
      return overlay.get(name) ?? undefined;
    }

    return getCookie(storeOptions.event, name);
  }

  /**
   * Retrieves all cookies as an object of key-value pairs.
   * @param storeOptions The options for the store, which must include an H3Event context.
   * @returns An object containing all cookies as key-value pairs.
   * @throws Will throw an error if storeOptions does not include an event.
   */
  getCookies(storeOptions?: StoreOptions): Record<string, string> {
    if (!storeOptions?.event) {
      throw new Error('Store options with an event are required to get cookies.');
    }

    // A copy, so the overlay never changes what h3 returned. It has no prototype, like the one h3 returns, so a
    // cookie named `__proto__` is a plain key.
    const cookies: Record<string, string> = Object.assign(Object.create(null), parseCookies(storeOptions.event));
    for (const [name, value] of overlays.get(storeOptions.event.node.res) ?? []) {
      if (value === null) {
        delete cookies[name];
      } else {
        cookies[name] = value;
      }
    }

    return cookies;
  }

  /**
   * Deletes a cookie by its name.
   * @param name The name of the cookie to delete.
   * @param storeOptions The options for the store, which must include an H3Event context.
   */
  deleteCookie(name: string, storeOptions?: StoreOptions): void {
    if (!storeOptions?.event) {
      throw new Error('Store options with an event are required to delete a cookie.');
    }
    
    deleteCookie(storeOptions.event, name);
    record(storeOptions.event, name, null);
  }
}
