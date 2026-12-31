import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Binding } from '../src/runtime/binding.ts';
import { DdsrRegistration } from '../src/runtime/ddsr.ts';
import { loadModels } from '../src/runtime/model.ts';
import { Bearer, portalFromEnv } from '../src/runtime/portal.ts';

const modelDir = join(import.meta.dirname, '../model');
const models = loadModels(modelDir);

test('without DDSR_TOKEN_URI there is no portal access', () => {
  assert.equal(portalFromEnv({}), undefined);
});

test('the portal access reads its secret from the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portal-'));
  writeFileSync(join(dir, 'secret'), 'geheim\n');
  const access = portalFromEnv({
    DDSR_TOKEN_URI: 'http://portal/token', DDSR_CLIENT_ID: 'app-shelly', DDSR_SECRET_FILE: join(dir, 'secret'),
    DDSR_ISSUER: 'http://portal/realm', DDSR_AUDIENCE: 'shelly',
  });
  assert.deepEqual(access, {
    tokenUri: 'http://portal/token', clientId: 'app-shelly', secret: 'geheim', issuer: 'http://portal/realm', audience: 'shelly',
  });
  assert.throws(() => portalFromEnv({ DDSR_TOKEN_URI: 'http://portal/token', DDSR_CLIENT_ID: 'x', DDSR_SECRET_FILE: join(dir, 'none') }), /no secret/);
});

test('in the portal: a token for the broker, a new one after 401, and the scheme in the implementation', async () => {
  const calls: { url: string; auth?: string; body?: string }[] = [];
  let tokens = 0;
  let refuseOnce = true;
  const fake = (async (url: string, init: any = {}) => {
    const auth = init.headers?.authorization;
    calls.push({ url, auth, body: init.body });
    if (url === 'http://portal/token') {
      assert.equal(auth, `Basic ${Buffer.from('app-shelly:geheim').toString('base64')}`);
      assert.equal(init.body, 'grant_type=client_credentials&scope=ddsr-broker');
      tokens++;
      return Response.json({ access_token: `t${tokens}`, expires_in: 300 });
    }
    if (url === 'http://broker/implementations' && refuseOnce) {
      refuseOnce = false;
      return new Response('expired', { status: 401 });
    }
    return new Response('ok');
  }) as any;
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    const binding = new Binding(models, () => {});
    binding.handle('shellies/announce', '{"id":"shelly1-A","model":"SHSW-1","mac":"A","ip":"192.168.60.131"}');
    const access = { tokenUri: 'http://portal/token', clientId: 'app-shelly', secret: 'geheim', issuer: 'http://portal/realm', audience: 'shelly' };
    const registration = new DdsrRegistration(modelDir, models.shelly, {
      broker: 'http://broker', advertisedHost: 'http://portal/api/shelly/api', provider: 'app-shelly', requestor: 'app-shelly',
      bearer: new Bearer(access, fake), issuer: access.issuer, audience: access.audience,
    });
    await registration.register(binding.devices.get('shelly1-A')!);
    const broker = calls.filter((c) => c.url.startsWith('http://broker/'));
    assert.ok(broker.every((c) => c.auth?.startsWith('Bearer t')), 'every call to the broker carries a token');
    assert.equal(tokens, 2, 'the 401 fetched a second token');
    const implementation = calls.filter((c) => c.url === 'http://broker/implementations').at(-1)!;
    assert.equal(implementation.auth, 'Bearer t2');
    assert.match(implementation.body!, /BearerTokenScheme/);
    assert.match(implementation.body!, /issuer="http:\/\/portal\/realm"/);
    assert.match(implementation.body!, /audiences="shelly"/);
    assert.match(implementation.body!, /host="http:\/\/portal\/api\/shelly\/api"/);
    assert.match(implementation.body!, /name="app-shelly:shelly1-A"/);
  } finally {
    globalThis.fetch = original;
  }
});
