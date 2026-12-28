/** `next/server` for the API routes that cloudflare/worker.ts answers without the Next.js server: only what they use. */
type CookieOptions = { httpOnly?: boolean; secure?: boolean; sameSite?: 'lax' | 'strict' | 'none'; path?: string; maxAge?: number };

export class NextResponse extends Response {
  static json(body: unknown, init?: ResponseInit) {
    const headers = new Headers(init?.headers); if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    return new NextResponse(JSON.stringify(body), { ...init, headers });
  }
  get cookies() {
    return {
      set: (name: string, value: string, options: CookieOptions = {}) => {
        const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`];
        if (options.maxAge !== undefined) parts.push(`Expires=${new Date(Date.now() + options.maxAge * 1000).toUTCString()}`, `Max-Age=${options.maxAge}`);
        if (options.secure) parts.push('Secure'); if (options.httpOnly) parts.push('HttpOnly'); if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
        this.headers.append('set-cookie', parts.join('; '));
      },
    };
  }
}
