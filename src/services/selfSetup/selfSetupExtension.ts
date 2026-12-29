// The assistant sets Off Grid AI up on the phone: skills here, and connectors when Pro adds them.
// Every change shows a card in the open chat and waits for Set it up. The rules and the card's
// words are @offgrid/self-setup, the same as Desktop.

import {
  checkSetupChange,
  connectorRequest,
  describeSetupChange,
  isSelfSetupTool,
  selfSetupToolSchemas,
  type SetupChange,
} from '@offgrid/self-setup';
import type { ToolExtension } from '../tools/extensions';
import type { ToolCall, ToolResult } from '../tools/types';
import { askOnPhone, useSetupAsks } from './setupAsks';
import { listPhoneSkills, useSkillStore } from './skillStore';

/** Connectors, when Pro is on: Pro owns the store and the sign-in. */
export interface SetupConnectorsPort {
  list(): { name: string; url: string }[];
  /** Add it and connect once; the sign-in opens in the browser when the server needs one. */
  add(c: { name: string; url: string }): Promise<{ ok: boolean; tools: number; error?: string }>;
  remove(name: string): boolean;
  /** Connectors Pro knows the address of; a message naming one offers the card from the app. */
  known?(): { name: string; url: string }[];
}

let connectorsPort: SetupConnectorsPort | null = null;

/** Pro hands its connectors over on activation, and null when Pro ends. */
export function setSetupConnectorsPort(port: SetupConnectorsPort | null): void {
  connectorsPort = port;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const OPTIONS = { commands: false, skills: true };

function result(call: ToolCall, content: string, started: number): ToolResult {
  return { toolCallId: call.id, name: call.name, content, durationMs: Date.now() - started };
}

async function addConnector(name: string, url: string): Promise<string> {
  if (!connectorsPort) return 'Connectors need Off Grid AI Pro on this phone.';
  const added = await connectorsPort.add({ name, url });
  if (!added.ok) {
    return `Added ${name}, but it did not connect: ${added.error ?? 'no answer'}. Sign in or fix it in Pro › Connectors.`;
  }
  const tools = added.tools === 1 ? '1 tool' : `${added.tools} tools`;
  return `Added ${name}. It offers ${tools}.`;
}

async function apply(change: SetupChange): Promise<string> {
  switch (change.kind) {
    case 'add_connector':
      return 'url' in change ? addConnector(change.name, change.url) : 'Connectors need Off Grid AI Pro on this phone.';
    case 'remove_connector':
      return connectorsPort?.remove(change.name) ? `Removed ${change.name}.` : `No connector named ${change.name}.`;
    case 'save_skill': {
      const before = listPhoneSkills().find(s => same(s.name, change.name));
      useSkillStore.getState().save({
        name: change.name,
        description: change.description,
        instructions: change.instructions,
        ...(before ? { originalName: before.name } : {}),
      });
      return `${before ? 'Updated' : 'Added'} the ${change.name} skill. Use it with /${change.name}.`;
    }
    case 'remove_skill': {
      const found = listPhoneSkills().find(s => same(s.name, change.name));
      if (!found || !useSkillStore.getState().remove(found.name)) return `No skill named ${change.name}.`;
      return `Removed the ${found.name} skill.`;
    }
  }
}

/** The known connector this message asks to add, not added yet; undefined without Pro. */
export function connectorOfferFor(message: string): { name: string; url: string } | undefined {
  const port = connectorsPort;
  if (!port?.known) return undefined;
  return connectorRequest(message, port.known(), name => port.list().some(c => same(c.name, name)));
}

/**
 * The person asked, in their own words, to add a connector Pro knows: offer the card from the app,
 * so a small model that never calls add_connector still gets them there. Resolves to what happened
 * after Set it up, or null when nothing was offered or they said Not now.
 */
export async function offerConnectorFromMessage(message: string): Promise<string | null> {
  const pick = connectorOfferFor(message);
  if (!pick) return null;
  const change = { kind: 'add_connector' as const, name: pick.name, url: pick.url };
  const ask = describeSetupChange(change);
  if (useSetupAsks.getState().asks.some(a => a.title === ask.title)) return null;
  const yes = await askOnPhone(ask);
  return yes ? apply(change) : null;
}

export const selfSetupExtension: ToolExtension = {
  id: 'self-setup',
  alwaysOffered: true,
  getSystemPromptHint: () =>
    'You can set Off Grid AI up: list_setup shows its connectors and skills; add_connector, remove_connector, save_skill and remove_skill change them after the person taps Set it up. Never ask for keys or passwords in chat.',
  getOpenAISchemas: () => selfSetupToolSchemas(OPTIONS),
  parseToolCalls: () => [],
  stripFromVisibleText: text => text,
  canHandle: isSelfSetupTool,
  enabledToolCount: () => 0,
  async execute(call) {
    const started = Date.now();
    if (call.name === 'list_setup') {
      const connectors = connectorsPort ? connectorsPort.list().map(c => `- ${c.name}: ${c.url}`) : [];
      const skills = listPhoneSkills().map(s => `- /${s.name}: ${s.description}`);
      return result(
        call,
        `Connectors:\n${connectors.join('\n') || '- none'}\nSkills:\n${skills.join('\n') || '- none'}`,
        started,
      );
    }
    const checked = checkSetupChange(call.name, call.arguments ?? {}, OPTIONS, {
      connector: name => !!connectorsPort?.list().some(c => same(c.name, name)),
      skill: name => listPhoneSkills().some(s => same(s.name, name)),
    });
    if (!checked.ok) return result(call, checked.error, started);
    if (checked.value.kind.endsWith('_connector') && !connectorsPort) {
      return result(call, 'Connectors need Off Grid AI Pro on this phone.', started);
    }
    const ask = describeSetupChange(checked.value);
    if (useSetupAsks.getState().asks.some(a => a.title === ask.title)) {
      return result(call, 'The person already has this card open. Wait for their answer.', started);
    }
    const yes = await askOnPhone(ask);
    if (!yes) return { ...result(call, 'The person said no. Nothing changed.', started), declined: true };
    return result(call, await apply(checked.value), started);
  },
};
