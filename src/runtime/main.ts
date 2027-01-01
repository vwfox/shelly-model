/**
 * Shelly runtime: follows the Shelly devices (Gen1 MQTT API) on the broker,
 * keeps one EObject per device and serves them over a small HTTP API.
 *
 *   GET  /devices                         all devices with their current state
 *   GET  /devices/<name>                  one device
 *   POST /devices/<name>/<operation>      invoke an EOperation, JSON body = arguments
 *
 * <name> is the device id (e.g. shelly1-40F5201D4930) or the friendly name.
 *
 * Environment:
 *   MQTT_URL        broker                  (default mqtt://localhost:1883)
 *   MQTT_TOPIC_PREFIX, MQTT_CA_FILE, MQTT_CERT_FILE, MQTT_KEY_FILE, MQTT_USERNAME, MQTT_PASSWORD_FILE …
 *                   prefix and sign-in at the broker, see mqtt-access.ts
 *   MQTT_LIB        mqtt package directory  (default /app/node_modules/mqtt, from the Zigbee2MQTT image)
 *   MODEL_DIR       model directory         (default ../../model)
 *   HTTP_PORT       default 8091
 *   DDSR_BROKER     broker REST root; when set, devices are registered there
 *   DDSR_ADVERTISE  base URL consumers use to reach this API (default http://<first non-local IPv4>:HTTP_PORT)
 *   DDSR_TOKEN_URI … in the portal: the token of the application's own client, see portal.ts
 *
 * Empty values count as unset (a package's configuration hands '' for a field left empty).
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { hostname, networkInterfaces } from 'node:os';
import type { EAttribute, EClass } from '@emfts/core';
import { Binding, PREFIX } from './binding.ts';
import { DdsrRegistration } from './ddsr.ts';
import { Bearer, portalFromEnv } from './portal.ts';
import { describe, incoming, mqttAccessFromEnv, outgoing } from './mqtt-access.ts';
import { loadModels, type ShellyDevice } from './model.ts';

const root = new URL('../..', import.meta.url).pathname;
const env = (key: string, fallback: string): string => process.env[key] || fallback;
const modelDir = env('MODEL_DIR', join(root, 'model'));
const models = loadModels(modelDir);

const mqtt = createRequire(join(env('MQTT_LIB', '/app/node_modules/mqtt'), 'package.json'))('.');
// unique per host: in a container the pid is always 1, and two runtimes with one id push each other off the broker
const access = mqttAccessFromEnv(process.env, { url: 'mqtt://localhost:1883', clientId: `shelly-runtime-${hostname()}-${process.pid}` });
const client = mqtt.connect(access.url, access.options);
// the binding sees the topics of the devices (shellies/…); the prefix is only on the broker (mqtt-access.ts)
const binding = new Binding(models, (topic, payload) => client.publish(outgoing(access.prefix, topic), payload));

function state(device: ShellyDevice): Record<string, unknown> {
  const eClass = device.object.eClass() as EClass;
  const values: Record<string, unknown> = {};
  for (const a of new Set(eClass.getEAllAttributes().toArray() as EAttribute[])) {
    if (device.object.eIsSet(a)) values[a.getName()!] = device.object.eGet(a);
  }
  return {
    model: eClass.getName(),
    capabilities: (eClass.getEAllSuperTypes().toArray() as EClass[])
      .filter((s) => s.getEPackage() === models.shelly && s.isInterface() && s.getName() !== 'Capability').map((s) => s.getName()),
    operations: [...new Set((eClass.getEAllOperations().toArray() as any[]).map((o) => o.getName()))],
    state: values,
  };
}

// DDSR registration, retried per device until the broker takes it.
let registration: DdsrRegistration | null = null;
const port = Number(env('HTTP_PORT', '8091'));
if (process.env.DDSR_BROKER) {
  const access = portalFromEnv();
  const ip = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? 'localhost';
  registration = new DdsrRegistration(modelDir, models.shelly, {
    broker: process.env.DDSR_BROKER, advertisedHost: env('DDSR_ADVERTISE', `http://${ip}:${port}`),
    provider: access?.clientId ?? 'shelly-runtime', requestor: access?.clientId ?? 'shelly-runtime',
    bearer: new Bearer(access), issuer: access?.issuer, audience: access?.audience,
  });
  if (access) console.log(`DDSR: registering as client ${access.clientId} at ${process.env.DDSR_BROKER}`);
}
const register = (device: ShellyDevice): void => {
  if (!registration) return;
  registration.register(device)
    .then((contracts) => console.log(`DDSR: ${device.id} registered (${contracts.join(', ')})`))
    .catch((e) => {
      console.warn(`DDSR registration of ${device.id} failed, retrying in 30 s: ${(e as Error).message}`);
      setTimeout(() => register(device), 30000);
    });
};

/** The friendly name lives only in the device settings, not in MQTT. */
async function friendlyName(device: ShellyDevice): Promise<void> {
  const f = (name: string) => device.object.eClass().getEStructuralFeature(name)!;
  const ip = device.object.eGet(f('ipAddress'));
  if (!ip) return;
  try {
    const settings = await (await fetch(`http://${ip}/settings`, { signal: AbortSignal.timeout(3000) })).json() as any;
    if (settings.name) device.object.eSet(f('friendlyName'), settings.name);
  } catch { /* the device id stays the name */ }
}

binding.onDevice = (device) => {
  console.log(`device: ${device.id} as ${device.object.eClass().getName()}`);
  friendlyName(device).finally(() => register(device));
};
binding.onChange = (device, attribute, value) => console.log(`${device.id}: ${attribute} = ${JSON.stringify(value)}`);

client.on('connect', () => {
  console.log(`MQTT connected to ${describe(access)}`);
  client.subscribe(outgoing(access.prefix, `${PREFIX}#`));
  binding.requestAnnounce();
});
client.on('error', (e: Error) => console.warn(`MQTT: ${e.message}`));
client.on('message', (topic: string, payload: Buffer) => {
  const own = incoming(access.prefix, topic);
  if (own !== undefined) binding.handle(own, payload.toString());
});

const server = createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const reply = (status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body, null, 1));
  };
  try {
    const parts = decodeURIComponent(new URL(req.url!, 'http://x').pathname).split('/').filter(Boolean);
    let body: any = {};
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    }
    if (req.method === 'GET' && parts[0] === 'devices' && parts.length === 1) {
      return reply(200, Object.fromEntries([...binding.devices.values()].map((d) => [d.id, state(d)])));
    }
    if (parts[0] === 'devices' && parts.length >= 2) {
      const device = binding.find(parts[1]);
      if (!device) return reply(404, { error: `unknown device ${parts[1]}` });
      if (req.method === 'GET' && parts.length === 2) return reply(200, state(device));
      if (req.method === 'POST' && parts.length === 3) {
        try { binding.invoke(device, parts[2], body); } catch (e) { return reply(400, { error: (e as Error).message }); }
        return reply(200, { ok: true });
      }
    }
    reply(404, { error: 'not found' });
  } catch (error) {
    reply(500, { error: (error as Error).message });
  }
});
server.listen(port, () => console.log(`HTTP API on port ${port}`));

const shutdown = async (): Promise<void> => {
  await registration?.withdraw().catch(() => {});
  server.close();
  client.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
