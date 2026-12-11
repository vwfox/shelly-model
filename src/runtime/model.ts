/**
 * Loads shelly.ecore and creates one dynamic EObject per Shelly device.
 *
 * Devices are not configured: they are created when their announce message
 * arrives, and the device class is the one whose 'shelly.device' annotation
 * names the model in that message.
 */
import { EResourceSetImpl, URI, type EClass, type EObject, type EPackage } from '@emfts/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ShellyDevice {
  id: string;
  /** Topic of the output, from the 'shelly.device' annotation (e.g. relay/0). */
  channel: string;
  object: EObject;
}

export interface Models {
  shelly: EPackage;
  /** Device classes by the model the device announces (e.g. SHSW-1). */
  classByType: Map<string, EClass>;
}

export function annotation(element: any, source: string): Map<string, string> | undefined {
  const details = element.getEAnnotation?.(source)?.getDetails();
  if (!details) return undefined;
  return new Map((details.keys() as string[]).map((k) => [k, details.getByKey(k) as string]));
}

export function loadModels(modelDir: string): Models {
  const resourceSet = new EResourceSetImpl();
  const resource = resourceSet.createResource(URI.createURI('shelly.ecore'));
  (resource as any).loadFromString(readFileSync(join(modelDir, 'shelly.ecore'), 'utf8'));
  const shelly = resource.getContents().get(0) as EPackage;
  const classByType = new Map<string, EClass>();
  for (const c of shelly.getEClassifiers().toArray() as any[]) {
    const type = annotation(c, 'shelly.device')?.get('type');
    if (type) classByType.set(type, c);
  }
  return { shelly, classByType };
}

export function createDevice(models: Models, id: string, type: string): ShellyDevice | undefined {
  const eClass = models.classByType.get(type);
  if (!eClass) return undefined;
  const object = models.shelly.getEFactoryInstance().create(eClass);
  object.eSet(eClass.getEStructuralFeature('deviceId')!, id);
  return { id, channel: annotation(eClass, 'shelly.device')!.get('channel')!, object };
}
