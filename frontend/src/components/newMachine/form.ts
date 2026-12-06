import type { WorkflowVersion } from "../../api/types";
import { defaultsOf, generators, type DeployHints } from "../../lib/deploy";
import { isObject, resolve, type JsonObject, type Schema } from "../../lib/jsonSchema";

/** How one secret of a new machine or service is settled: a key in the store, a value made when it is committed, or none. */
export interface SecretState {
  mode: "store" | "generate" | "none";
  store: string;
  labels: string;
  agentName: string;
}

export const generatorLabels: Record<string, string> = {
  [generators.agentEnrollmentToken]: "a one-time agent enrollment token",
  [generators.randomPassword]: "a random password",
};

/** The sections a workflow's form edits: a guest's hardware, network and inputs, a service's inputs. */
export function sectionsOf(version: WorkflowVersion): string[] {
  return version.manages === "service" ? ["inputs"] : ["hardware", "network", "inputs"];
}

export function schemaOf(version: WorkflowVersion): Schema {
  if (isObject(version.inputs)) return version.inputs as Schema;
  // Without an inputs schema, each section is edited as YAML.
  return { type: "object", properties: Object.fromEntries(sectionsOf(version).map((s) => [s, {}])) };
}

/** The form's starting value: the schema's defaults, in the sections the workflow's form edits. */
export function startingValue(version: WorkflowVersion): JsonObject {
  const defaults = defaultsOf(schemaOf(version));
  const value: JsonObject = {};
  for (const section of sectionsOf(version)) {
    const part = isObject(defaults) ? defaults[section] : undefined;
    if (isObject(part)) value[section] = part;
  }
  return value;
}

/** Whether the workflow's form has `hardware.cores` and `hardware.memory` (MiB), so the dialog can ask for a size. */
export function sizeFields(version: WorkflowVersion | null): { cores: boolean; memory: boolean } {
  if (!version || version.manages === "service" || !isObject(version.inputs)) return { cores: false, memory: false };
  const root = version.inputs as Schema;
  const hardware = resolve(isObject(root.properties) ? root.properties.hardware : undefined, root);
  const props = isObject(hardware.properties) ? hardware.properties : {};
  return { cores: "cores" in props, memory: "memory" in props };
}

/** Every secret the deploy has to settle: those the workflow requires, then those its `ui.secrets` describe. */
export function secretNames(version: WorkflowVersion, hints: DeployHints): string[] {
  return [...version.secrets, ...Object.keys(hints.secrets).filter((n) => !version.secrets.includes(n))];
}

export function labelsOf(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}
