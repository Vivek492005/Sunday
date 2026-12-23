import { describe, expect, it } from 'vitest';
import { fillVariables, parseDotenv, parseHttpFile, prepareRequest, requestAtLine } from './httpRequests';

const FILE = `@host = api.example.com
@base = https://{{host}}/v1
@token = abc

### List users
# @name list
GET {{base}}/users
  ?page=2
  &size=10
Authorization: Bearer {{token}}
// a comment line among the headers
Accept: application/json

###

POST {{base}}/users HTTP/1.1
Content-Type: application/json

{
  "name": "Ada",
  "id": "{{$guid}}"
}


###
https://example.com/ping
`;

describe('REST Client: reading a .http file', () => {
  const parsed = parseHttpFile(FILE);

  it('finds each request, its line, name, method, URL (with ? and & lines), headers and body', () => {
    expect(parsed.requests).toHaveLength(3);
    expect(parsed.requests[0]).toEqual({
      line: 7,
      name: 'list',
      method: 'GET',
      url: '{{base}}/users?page=2&size=10',
      headers: [
        ['Authorization', 'Bearer {{token}}'],
        ['Accept', 'application/json'],
      ],
      body: '',
    });
    expect(parsed.requests[1]).toMatchObject({ line: 16, method: 'POST', url: '{{base}}/users', headers: [['Content-Type', 'application/json']] });
    expect(parsed.requests[1].body).toBe('{\n  "name": "Ada",\n  "id": "{{$guid}}"\n}');
    expect(parsed.requests[2]).toMatchObject({ line: 26, method: 'GET', url: 'https://example.com/ping', body: '' });
    expect(parsed.requests[2].name).toBeUndefined();
  });

  it('reads file variables', () => {
    expect(parsed.variables).toEqual({ host: 'api.example.com', base: 'https://{{host}}/v1', token: 'abc' });
  });

  it('finds the request a line belongs to', () => {
    expect(requestAtLine(parsed, 3)).toBeNull();
    expect(requestAtLine(parsed, 9)?.line).toBe(7);
    expect(requestAtLine(parsed, 20)?.line).toBe(16);
    expect(requestAtLine(parsed, 99)?.line).toBe(26);
  });

  it('reads CRLF files the same way', () => {
    expect(parseHttpFile(FILE.replace(/\n/g, '\r\n'))).toEqual(parsed);
  });
});

describe('REST Client: variables', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');

  it('fills file variables that use each other, and system variables', () => {
    const vars = { host: 'h.test', base: 'https://{{host}}' };
    expect(fillVariables('{{base}}/a', vars)).toBe('https://h.test/a');
    expect(fillVariables('{{$guid}}', {}, { uuid: () => 'u-1' })).toBe('u-1');
    expect(fillVariables('{{$randomInt 10 20}}', {}, { random: () => 0.5 })).toBe('15');
    expect(fillVariables('{{$timestamp}}', {}, { now })).toBe(String(now.getTime() / 1000));
    expect(fillVariables('{{$timestamp -1 d}}', {}, { now })).toBe(String(now.getTime() / 1000 - 86400));
    expect(fillVariables('{{$datetime iso8601}}', {}, { now })).toBe('2026-12-23T10:00:00.000Z');
    expect(fillVariables('{{$datetime rfc1123 1 h}}', {}, { now })).toBe('Wed, 23 Dec 2026 11:00:00 GMT');
    expect(fillVariables('{{$localDatetime iso8601}}', {}, { now })).toMatch(/^2026-12-23T\d\d:\d\d:00[+-]\d\d:\d\d$/);
    expect(fillVariables('{{$dotenv API_KEY}}', {}, { dotenv: { API_KEY: 'k' } })).toBe('k');
  });

  it('says what is wrong instead of sending a half-filled request', () => {
    expect(() => fillVariables('{{missing}}', {})).toThrow(/@missing = value/);
    expect(() => fillVariables('{{a}}', { a: '{{b}}', b: '{{a}}' })).toThrow(/loop/);
    expect(() => fillVariables('{{$randomInt 5 1}}', {})).toThrow(/larger maximum/);
    expect(() => fillVariables('{{$timestamp 1 y}}', {})).toThrow(/offset/);
    expect(() => fillVariables('{{$dotenv NOPE}}', {}, { dotenv: {} })).toThrow(/no NOPE in the \.env file/);
    expect(() => fillVariables('{{$unknownThing}}', {})).toThrow(/does not know/);
  });

  it('never reads environment variables into a request', () => {
    expect(() => fillVariables('{{$processEnv HOME}}', {})).toThrow(/does not put your environment variables/);
  });

  it('reads a .env file', () => {
    expect(parseDotenv('# c\nA=1\nexport B = "two words"\nC=\'x\'\nnot a line\n')).toEqual({ A: '1', B: 'two words', C: 'x' });
  });
});

describe('REST Client: preparing a request', () => {
  it('fills variables everywhere and keeps the body', () => {
    const { requests, variables } = parseHttpFile(FILE);
    const ready = prepareRequest(requests[1], variables, { uuid: () => 'u-9' });
    expect(ready).toEqual({
      method: 'POST',
      url: 'https://api.example.com/v1/users',
      headers: [['Content-Type', 'application/json']],
      body: '{\n  "name": "Ada",\n  "id": "u-9"\n}',
    });
    expect(prepareRequest(requests[0], variables).headers[0]).toEqual(['Authorization', 'Bearer abc']);
    expect(prepareRequest(requests[0], variables).body).toBeUndefined();
  });

  it('a path takes its host from the Host header; only http and https', () => {
    const base = { line: 1, method: 'GET', headers: [] as [string, string][], body: '' };
    expect(prepareRequest({ ...base, url: '/x', headers: [['Host', 'h.test:8080']] }, {}).url).toBe('http://h.test:8080/x');
    expect(() => prepareRequest({ ...base, url: '/x' }, {})).toThrow(/Host header/);
    expect(() => prepareRequest({ ...base, url: 'file:///etc/hosts' }, {})).toThrow(/file: URLs cannot be sent/);
    expect(() => prepareRequest({ ...base, url: 'nonsense' }, {})).toThrow(/not a URL/);
  });
});
