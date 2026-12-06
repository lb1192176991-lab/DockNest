import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-domain-facts-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { normalizeRouting, storeRouting, routingOf, domainName } = await import('../src/domains/facts.js');

test('normalizeRouting rejects a missing report or a wrong format', () => {
  assert.equal(normalizeRouting(null), null);
  assert.equal(normalizeRouting('routing'), null);
  assert.equal(normalizeRouting({}), null);
  assert.equal(normalizeRouting({ format: 2, routes: [] }), null);
});

test('a route with an unknown proxy or no valid domain is dropped', () => {
  const facts = normalizeRouting({ format: 1, routes: [
    { proxy: 'apache', domains: ['shop.example.com'] },
    { proxy: 'nginx', domains: [] },
    { proxy: 'nginx', domains: ['*.example.com'] },
    { proxy: 'traefik', domains: ['shop.example.com'] },
  ] });
  assert.deepEqual(facts.routes, [{ proxy: 'traefik', domains: ['shop.example.com'], upstreams: [], containers: [], static: false, understood: true, listen: [], certificates: [] }]);
});

test('domainName normalizes case and a trailing dot and rejects wildcards and over-long names', () => {
  assert.equal(domainName('SHOP.Example.COM.'), 'shop.example.com');
  assert.equal(domainName('*.example.com'), null);
  assert.equal(domainName('a'.repeat(254) + '.com'), null);
  assert.equal(domainName(''), null);
  assert.equal(domainName(null), null);
});

test('ports outside 1-65535, strings and duplicates are dropped', () => {
  const facts = normalizeRouting({ format: 1, routes: [{ proxy: 'nginx', domains: ['shop.example.com'], listen: [80, 0, 65536, '80', 80, 443] }] });
  assert.deepEqual(facts.routes[0].listen, [80, 443]);
});

test('a document root with .. is dropped and root is kept only for static routes', () => {
  const facts = normalizeRouting({ format: 1, routes: [
    { proxy: 'nginx', domains: ['shop.example.com'], static: true, root: '/var/www' },
    { proxy: 'nginx', domains: ['cdn.example.com'], static: true, root: '/var/../etc' },
    { proxy: 'nginx', domains: ['api.example.com'], root: '/var/www' },
  ] });
  assert.deepEqual(facts.routes.map(route => route.root ?? null), ['/var/www', null, null]);
});

test('incomplete is true unless the report says false', () => {
  assert.equal(normalizeRouting({ format: 1 }).incomplete, true);
  assert.equal(normalizeRouting({ format: 1, incomplete: true }).incomplete, true);
  assert.equal(normalizeRouting({ format: 1, incomplete: false }).incomplete, false);
});

test('storeRouting then routingOf returns the same facts', () => {
  const serverId = randomUUID();
  const facts = normalizeRouting({ format: 1, incomplete: false, addresses: ['10.0.0.5'], port80: false,
    routes: [{ proxy: 'caddy', domains: ['shop.example.com'], upstreams: ['http://10.0.0.5:8080'], containers: ['shop-web'], static: false, understood: true, listen: [80, 443], certificates: ['shop.example.com'] }],
    notUnderstood: [{ proxy: 'traefik', container: 'forum-web', router: 'forum-router' }],
    proxies: [{ proxy: 'caddy', container: 'shop-web', running: true }],
    containers: [{ name: 'shop-web', running: true, health: 'healthy', published: [8080] }],
    certificates: [{ source: 'certbot', name: 'shop.example.com', domains: ['shop.example.com'], notAfter: 4102444800, expired: false, renewal: 'ok' }] });
  storeRouting(serverId, facts);
  assert.deepEqual(routingOf(serverId), facts);
});

test('an oversized report comes back shortened and marked incomplete', () => {
  const serverId = randomUUID();
  const longUpstreams = Array.from({ length: 20 }, (_, index) => 'http://' + 'h'.repeat(240) + String(index).padStart(10, '0') + ':8080');
  const route = { proxy: 'nginx', domains: ['shop.example.com'], upstreams: longUpstreams };
  const facts = normalizeRouting({ format: 1, incomplete: false, routes: new Array(200).fill(route) });
  assert.ok(JSON.stringify(facts).length > 256 * 1024, 'the report is larger than 256 KB');
  storeRouting(serverId, facts);
  const stored = routingOf(serverId);
  assert.equal(stored.incomplete, true);
  assert.equal(stored.routes.length, 50);
  assert.deepEqual(stored.routes[0], facts.routes[0]);
});
