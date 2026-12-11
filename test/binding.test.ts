import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Binding } from '../src/runtime/binding.ts';
import { loadModels } from '../src/runtime/model.ts';

const models = loadModels(join(import.meta.dirname, '../model'));

function setup() {
  const sent: [string, string][] = [];
  const binding = new Binding(models, (t, p) => sent.push([t, p]));
  return { binding, sent };
}
const get = (binding: Binding, id: string, name: string) => {
  const o = binding.devices.get(id)!.object;
  return o.eGet(o.eClass().getEStructuralFeature(name)!);
};

test('announce creates the device class from the model', () => {
  const { binding } = setup();
  binding.handle('shellies/announce', '{"id":"shelly1-40F5201D4930","model":"SHSW-1","mac":"40F5201D4930","ip":"192.168.60.131","fw_ver":"v1.12.1"}');
  const d = binding.devices.get('shelly1-40F5201D4930')!;
  assert.equal(d.object.eClass().getName(), 'Shelly1');
  assert.equal(d.channel, 'relay/0');
  assert.equal(get(binding, d.id, 'ipAddress'), '192.168.60.131');
});

test('relay and input state follow the topics', () => {
  const { binding } = setup();
  binding.handle('shellies/shelly1-A/announce', '{"id":"shelly1-A","model":"SHSW-1"}');
  binding.handle('shellies/shelly1-A/relay/0', 'on');
  binding.handle('shellies/shelly1-A/input/0', '1');
  binding.handle('shellies/shelly1-A/online', 'true');
  assert.equal(get(binding, 'shelly1-A', 'state'), true);
  assert.equal(get(binding, 'shelly1-A', 'input'), true);
  assert.equal(get(binding, 'shelly1-A', 'online'), true);
  binding.handle('shellies/shelly1-A/relay/0', 'off');
  assert.equal(get(binding, 'shelly1-A', 'state'), false);
});

test('RGBW2 status JSON, power and energy', () => {
  const { binding } = setup();
  binding.handle('shellies/announce', '{"id":"shellyrgbw2-AFA3AD","model":"SHRGBW2"}');
  binding.handle('shellies/shellyrgbw2-AFA3AD/color/0/status', '{"ison":true,"mode":"color","red":19,"green":255,"blue":255,"white":0,"gain":100,"power":0}');
  binding.handle('shellies/shellyrgbw2-AFA3AD/color/0/power', '4.5');
  binding.handle('shellies/shellyrgbw2-AFA3AD/color/0/energy', '120');
  assert.equal(get(binding, 'shellyrgbw2-AFA3AD', 'red'), 19);
  assert.equal(get(binding, 'shellyrgbw2-AFA3AD', 'gain'), 100);
  assert.equal(get(binding, 'shellyrgbw2-AFA3AD', 'power'), 4.5);
  assert.equal(get(binding, 'shellyrgbw2-AFA3AD', 'energy'), 2);
});

test('operations publish the declared payload', () => {
  const { binding, sent } = setup();
  binding.handle('shellies/announce', '{"id":"shelly1-A","model":"SHSW-1"}');
  binding.handle('shellies/announce', '{"id":"shellyrgbw2-B","model":"SHRGBW2"}');
  binding.invoke(binding.devices.get('shelly1-A')!, 'on', {});
  binding.handle('shellies/shellyrgbw2-B/color/0/status', '{"red":1,"green":2,"blue":3,"white":4,"gain":50}');
  binding.invoke(binding.devices.get('shellyrgbw2-B')!, 'setColor', { red: 255 });
  binding.invoke(binding.devices.get('shellyrgbw2-B')!, 'toggle', {});
  assert.deepEqual(sent, [
    ['shellies/shelly1-A/relay/0/command', 'on'],
    ['shellies/shellyrgbw2-B/color/0/set', '{"turn":"on","red":255,"green":2,"blue":3,"white":4,"gain":50}'],
    ['shellies/shellyrgbw2-B/color/0/command', 'toggle'],
  ]);
  assert.throws(() => binding.invoke(binding.devices.get('shelly1-A')!, 'setColor', {}), /no operation/);
});

test('messages of an unknown device ask it once to announce itself', () => {
  const { binding, sent } = setup();
  binding.handle('shellies/shelly1-X/relay/0', 'on');
  binding.handle('shellies/shelly1-X/relay/0', 'on');
  assert.deepEqual(sent, [['shellies/shelly1-X/command', 'announce']]);
});
