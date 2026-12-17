import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { setCookie, getCookie, parseCookies, deleteCookie, createEvent } from 'h3';
import { NuxtCookieHandler } from '../utils/cookie-handler';
import type { H3Event } from 'h3';

vi.mock('h3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('h3')>();
  return {
    ...actual,
    setCookie: vi.fn(),
    getCookie: vi.fn(),
    parseCookies: vi.fn(),
    deleteCookie: vi.fn(),
  };
});

// A real h3 event (createEvent is not mocked above), so the fixture is type-checked and has its own response.
function newEvent(): H3Event {
  const req = new IncomingMessage(new Socket());
  return createEvent(req, new ServerResponse(req));
}

describe('NuxtCookieHandler', () => {
  let handler: NuxtCookieHandler;
  let mockEvent: H3Event;

  beforeEach(() => {
    handler = new NuxtCookieHandler();
    mockEvent = { node: { req: {}, res: {} } } as H3Event;
    vi.clearAllMocks();
  });

  it('setCookie calls h3 setCookie with correct parameters', () => {
    const options = { event: mockEvent };
    handler.setCookie('test-name', 'test-value', { maxAge: 3600 }, options);
    expect(setCookie).toHaveBeenCalledWith(mockEvent, 'test-name', 'test-value', { maxAge: 3600 });
  });

  it('getCookie calls h3 getCookie and returns value', () => {
    vi.mocked(getCookie).mockReturnValue('retrieved-value');
    const options = { event: mockEvent };
    const result = handler.getCookie('test-name', options);
    expect(getCookie).toHaveBeenCalledWith(mockEvent, 'test-name');
    expect(result).toBe('retrieved-value');
  });

  it('getCookies calls h3 parseCookies and returns values', () => {
    vi.mocked(parseCookies).mockReturnValue({ 'cookie1': 'value1' });
    const options = { event: mockEvent };
    const result = handler.getCookies(options);
    expect(parseCookies).toHaveBeenCalledWith(mockEvent);
    expect(result).toEqual({ 'cookie1': 'value1' });
  });

  it('deleteCookie calls h3 deleteCookie', () => {
    const options = { event: mockEvent };
    handler.deleteCookie('test-name', options);
    expect(deleteCookie).toHaveBeenCalledWith(mockEvent, 'test-name');
  });

  it('setCookie throws error if event is missing', () => {
    expect(() => handler.setCookie('test', 'value', {}, undefined)).toThrow('Store options with an event are required to set a cookie.');
  });

  // h3 parses the Cookie request header again on every read, so a cookie written to the response is invisible to a
  // later read of the same request. The handler records its own writes per event and reads them back.
  // The h3 functions are mocked here, so these tests also assert which of them are (not) called.
  describe('reads its own writes within one request', () => {
    it('getCookie returns a value set earlier for the same event', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      handler.setCookie('s', 'written', { maxAge: 60 }, options);

      expect(handler.getCookie('s', options)).toBe('written');
    });

    it('getCookie falls back to h3 for names never written', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      handler.setCookie('s', 'written', undefined, options);

      expect(handler.getCookie('other', options)).toBe('from-request');
      expect(getCookie).toHaveBeenCalledWith(mockEvent, 'other');
    });

    it('getCookie returns undefined after deleteCookie', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      handler.deleteCookie('s', options);

      expect(handler.getCookie('s', options)).toBeUndefined();
    });

    it('getCookie returns undefined after setCookie then deleteCookie', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      handler.setCookie('s', 'written', undefined, options);
      handler.deleteCookie('s', options);

      expect(handler.getCookie('s', options)).toBeUndefined();
    });

    it('getCookie returns the new value after deleteCookie then setCookie', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      handler.deleteCookie('s', options);
      handler.setCookie('s', 'again', undefined, options);

      expect(handler.getCookie('s', options)).toBe('again');
    });

    it('setCookie with maxAge 0 is a clear: a later read does not find the cookie, and h3 still gets maxAge 0', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      vi.mocked(parseCookies).mockReturnValue({ s: 'old', other: 'x' });
      const options = { event: mockEvent };

      handler.setCookie('s', '', { maxAge: 0 }, options);

      expect(setCookie).toHaveBeenCalledWith(mockEvent, 's', '', { maxAge: 0 });
      expect(handler.getCookie('s', options)).toBeUndefined();
      expect(handler.getCookies(options)).toEqual({ other: 'x' });
    });

    it('getCookies lets written values win and omits deleted names', () => {
      vi.mocked(parseCookies).mockReturnValue({ a: '1', s: 'old' });
      const options = { event: mockEvent };

      handler.setCookie('s', 'new', undefined, options);
      handler.deleteCookie('a', options);

      expect(handler.getCookies(options)).toEqual({ s: 'new' });
    });

    it('getCookies includes a name that the request did not carry', () => {
      vi.mocked(parseCookies).mockReturnValue({ a: '1' });
      const options = { event: mockEvent };

      handler.setCookie('s.0', 'chunk', undefined, options);

      expect(handler.getCookies(options)).toEqual({ a: '1', 's.0': 'chunk' });
    });

    it('getCookies returns a new object and does not change the one h3 returned', () => {
      const fromH3 = { a: '1', s: 'old' };
      vi.mocked(parseCookies).mockReturnValue(fromH3);
      const options = { event: mockEvent };

      handler.setCookie('s', 'new', undefined, options);
      handler.deleteCookie('a', options);
      const result = handler.getCookies(options);

      expect(result).not.toBe(fromH3);
      expect(fromH3).toEqual({ a: '1', s: 'old' });
    });

    it('getCookies returns a new object when nothing was written', () => {
      const fromH3 = { a: '1' };
      vi.mocked(parseCookies).mockReturnValue(fromH3);

      const result = handler.getCookies({ event: mockEvent });

      expect(result).toEqual({ a: '1' });
      expect(result).not.toBe(fromH3);
    });

    it('overlay is per event', () => {
      const eventA = newEvent();
      const eventB = newEvent();
      vi.mocked(getCookie).mockReturnValue('from-request-b');
      vi.mocked(parseCookies).mockReturnValue({ s: 'old-b' });

      handler.setCookie('s', 'written-a', undefined, { event: eventA });
      handler.deleteCookie('gone', { event: eventA });

      expect(handler.getCookie('s', { event: eventA })).toBe('written-a');
      expect(handler.getCookie('s', { event: eventB })).toBe('from-request-b');
      expect(getCookie).toHaveBeenCalledWith(eventB, 's');
      expect(handler.getCookies({ event: eventB })).toEqual({ s: 'old-b' });
    });

    it('a new handler instance sees the writes of the same event', () => {
      // useAuth0 builds one NuxtCookieHandler for the transaction store and another for the state store.
      vi.mocked(getCookie).mockReturnValue('from-request');
      const options = { event: mockEvent };

      new NuxtCookieHandler().setCookie('s', 'written', undefined, options);

      expect(new NuxtCookieHandler().getCookie('s', options)).toBe('written');
    });

    it('deleteCookie of a name that was never set does not throw', () => {
      vi.mocked(parseCookies).mockReturnValue({ a: '1' });
      const options = { event: mockEvent };

      expect(() => handler.deleteCookie('never-set', options)).not.toThrow();
      expect(handler.getCookie('never-set', options)).toBeUndefined();
      expect(handler.getCookies(options)).toEqual({ a: '1' });
    });

    it('a session that shrinks leaves only the new chunk visible', () => {
      // The request carried three chunks. The store writes one chunk, then deletes the other two.
      vi.mocked(parseCookies).mockReturnValue({ 's.0': 'old0', 's.1': 'old1', 's.2': 'old2', other: 'x' });
      const options = { event: mockEvent };

      handler.setCookie('s.0', 'new0', undefined, options);
      handler.deleteCookie('s.1', options);
      handler.deleteCookie('s.2', options);

      expect(handler.getCookies(options)).toEqual({ 's.0': 'new0', other: 'x' });
      expect(handler.getCookie('s.1', options)).toBeUndefined();
      expect(handler.getCookie('s.2', options)).toBeUndefined();
    });

    it('still sends the same calls to h3, with the same arguments', () => {
      const options = { event: mockEvent };

      handler.setCookie('s', 'v', { maxAge: 3600, httpOnly: true }, options);
      handler.deleteCookie('s', options);

      expect(setCookie).toHaveBeenCalledTimes(1);
      expect(setCookie).toHaveBeenCalledWith(mockEvent, 's', 'v', { maxAge: 3600, httpOnly: true });
      expect(deleteCookie).toHaveBeenCalledTimes(1);
      expect(deleteCookie).toHaveBeenCalledWith(mockEvent, 's');
    });

    it('does not record a write when h3 throws', () => {
      vi.mocked(getCookie).mockReturnValue('from-request');
      vi.mocked(setCookie).mockImplementationOnce(() => {
        throw new Error('headers already sent');
      });
      const options = { event: mockEvent };

      expect(() => handler.setCookie('s', 'written', undefined, options)).toThrow('headers already sent');

      expect(handler.getCookie('s', options)).toBe('from-request');
    });

    it('getCookie and getCookies throw without an event', () => {
      expect(() => handler.getCookie('s', undefined)).toThrow('Store options with an event are required to get a cookie.');
      expect(() => handler.getCookies(undefined)).toThrow('Store options with an event are required to get cookies.');
      expect(() => handler.deleteCookie('s', undefined)).toThrow('Store options with an event are required to delete a cookie.');
    });
  });
});