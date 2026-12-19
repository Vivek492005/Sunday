import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { devServerUp, loopbackTarget } from './devServerProbe.js';

describe('loopbackTarget', () => {
  it('local addresses with their port', () => {
    expect(loopbackTarget('http://localhost:5173/')).toEqual({ host: 'localhost', port: 5173 });
    expect(loopbackTarget('http://127.0.0.1:3000/app')).toEqual({ host: '127.0.0.1', port: 3000 });
    expect(loopbackTarget('http://[::1]:8080')).toEqual({ host: '::1', port: 8080 });
    expect(loopbackTarget('https://localhost')).toEqual({ host: 'localhost', port: 443 });
    expect(loopbackTarget('http://0.0.0.0:4000')).toEqual({ host: '127.0.0.1', port: 4000 });
  });

  it('never another machine, another scheme, or garbage', () => {
    for (const u of ['http://192.168.1.5:5173', 'http://example.com:80', 'http://169.254.169.254/', 'file:///c:/x.html', 'ftp://localhost:21', 'not a url', 'http://localhost.evil.com:80']) {
      expect(loopbackTarget(u)).toBeNull();
    }
  });
});

describe('devServerUp', () => {
  let server: net.Server | null = null;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it('true while a server listens, false once it stops', async () => {
    server = net.createServer((s) => s.end());
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    expect(await devServerUp(`http://127.0.0.1:${port}/`)).toBe(true);
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    expect(await devServerUp(`http://127.0.0.1:${port}/`)).toBe(false);
  });

  it('an address that is not local is never tried', async () => {
    expect(await devServerUp('http://example.com:80/')).toBe(false);
  });
});
