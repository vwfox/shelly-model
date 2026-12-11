/**
 * Generic MQTT binding: reads the 'shelly.mqtt' annotations of the device
 * class and maps topics to attributes and operations to publications.
 * Nothing in here knows a specific capability.
 */
import type { EAttribute, EClass, EOperation } from '@emfts/core';
import { annotation, createDevice, type Models, type ShellyDevice } from './model.ts';

export const PREFIX = 'shellies/';

export interface Publisher { (topic: string, payload: string): void }

interface AttributeBinding { attribute: EAttribute; field?: string; scale?: number }

export class Binding {
  readonly devices = new Map<string, ShellyDevice>();
  /** Called after a new device has been created from its announce message. */
  onDevice: (device: ShellyDevice) => void = () => {};
  onChange: (device: ShellyDevice, attribute: string, value: unknown) => void = () => {};
  private readonly topics = new Map<EClass, Map<string, AttributeBinding[]>>();

  private readonly models: Models;
  private readonly publish: Publisher;

  constructor(models: Models, publish: Publisher) {
    this.models = models;
    this.publish = publish;
  }

  /** Asks every device (or one) to announce itself. */
  requestAnnounce(id?: string): void {
    if (id) this.publish(`${PREFIX}${id}/command`, 'announce');
    else this.publish(`${PREFIX}command`, 'announce');
  }

  /** Relative topic -> attributes, per device class and channel. */
  private bindings(device: ShellyDevice): Map<string, AttributeBinding[]> {
    const eClass = device.object.eClass() as EClass;
    let map = this.topics.get(eClass);
    if (map) return map;
    map = new Map();
    for (const attribute of new Set(eClass.getEAllAttributes().toArray() as EAttribute[])) {
      const details = annotation(attribute, 'shelly.mqtt');
      if (!details?.get('topic')) continue;
      const topic = details.get('topic')!.replaceAll('${channel}', device.channel);
      const scale = details.get('scale');
      map.set(topic, [...(map.get(topic) ?? []), { attribute, field: details.get('field'), scale: scale ? Number(scale) : undefined }]);
    }
    this.topics.set(eClass, map);
    return map;
  }

  /** Handles one message from the broker. */
  handle(topic: string, payload: string): void {
    if (!topic.startsWith(PREFIX)) return;
    const [id, ...rest] = topic.slice(PREFIX.length).split('/');
    const relative = rest.join('/');
    if (!relative || id === 'announce' || id === 'command') {
      if (id === 'announce') this.announce(payload);
      return;
    }
    let device = this.devices.get(id);
    if (!device) {
      if (relative === 'announce') device = this.announce(payload);
      else if (relative !== 'command' && !this.asked.has(id)) { this.asked.add(id); this.requestAnnounce(id); }
      if (!device) return;
    }
    for (const b of this.bindings(device).get(relative) ?? []) {
      let value: unknown = payload;
      if (b.field) {
        try { value = JSON.parse(payload)[b.field]; } catch { continue; }
        if (value === undefined) continue;
      }
      this.set(device, b, value);
    }
  }

  private readonly asked = new Set<string>();

  private announce(payload: string): ShellyDevice | undefined {
    let a: any;
    try { a = JSON.parse(payload); } catch { return undefined; }
    if (!a?.id) return undefined;
    const existing = this.devices.get(a.id);
    if (existing) { this.handleAnnounceFields(existing, payload); return existing; }
    const device = createDevice(this.models, a.id, a.model);
    if (!device) {
      if (!this.asked.has(`model:${a.id}`)) { this.asked.add(`model:${a.id}`); console.log(`unknown Shelly model ${a.model} (${a.id})`); }
      return undefined;
    }
    this.devices.set(a.id, device);
    this.handleAnnounceFields(device, payload);
    this.onDevice(device);
    return device;
  }

  private handleAnnounceFields(device: ShellyDevice, payload: string): void {
    for (const b of this.bindings(device).get('announce') ?? []) {
      try { const v = JSON.parse(payload)[b.field!]; if (v !== undefined) this.set(device, b, v); } catch { /* not JSON */ }
    }
  }

  private set(device: ShellyDevice, b: AttributeBinding, raw: unknown): void {
    const type = b.attribute.getEType()?.getName();
    let value: unknown;
    switch (type) {
      case 'EBoolean': value = raw === true || raw === 1 || ['on', 'true', '1'].includes(String(raw).trim().toLowerCase()); break;
      case 'EInt': case 'ELong': value = Math.round(Number(raw) * (b.scale ?? 1)); break;
      case 'EDouble': case 'EFloat': value = Number(raw) * (b.scale ?? 1); break;
      default: value = String(raw);
    }
    if (typeof value === 'number' && Number.isNaN(value)) return;
    const name = b.attribute.getName()!;
    const old = device.object.eIsSet(b.attribute) ? device.object.eGet(b.attribute) : undefined;
    device.object.eSet(b.attribute, value);
    if (old !== value) this.onChange(device, name, value);
  }

  /** Invokes an operation: publishes its payload template with the arguments filled in. */
  invoke(device: ShellyDevice, operation: string, args: Record<string, unknown>): void {
    const eClass = device.object.eClass() as EClass;
    const op = (eClass.getEAllOperations().toArray() as EOperation[]).find((o) => o.getName() === operation);
    if (!op) throw new Error(`${eClass.getName()} has no operation ${operation}`);
    const details = annotation(op, 'shelly.mqtt');
    if (!details?.get('topic')) throw new Error(`operation ${operation} has no MQTT binding`);
    const value = (name: string): unknown => {
      if (args[name] !== undefined && args[name] !== null) return args[name];
      const attribute = eClass.getEStructuralFeature(name);
      if (attribute && device.object.eIsSet(attribute)) return device.object.eGet(attribute);
      throw new Error(`argument ${name} is missing and the device has not reported it yet`);
    };
    for (const p of op.getEParameters().toArray() as any[]) {
      const v = args[p.getName()];
      if (v !== undefined && v !== null && ['EInt', 'EDouble'].includes(p.getEType()?.getName()) && !Number.isFinite(Number(v))) {
        throw new Error(`argument ${p.getName()} must be a number`);
      }
    }
    const fill = (template: string): string => template
      .replaceAll('${channel}', device.channel)
      .replace(/\$\{(\w+)\}/g, (_, name) => { const v = value(name); return typeof v === 'number' || typeof v === 'boolean' ? String(v) : /^-?\d+(\.\d+)?$/.test(String(v)) ? String(v) : JSON.stringify(v); });
    this.publish(`${PREFIX}${device.id}/${fill(details.get('topic')!)}`, fill(details.get('payload') ?? ''));
  }

  find(name: string): ShellyDevice | undefined {
    if (this.devices.has(name)) return this.devices.get(name);
    for (const d of this.devices.values()) {
      const f = d.object.eClass().getEStructuralFeature('friendlyName')!;
      if (d.object.eGet(f) === name) return d;
    }
    return undefined;
  }
}
