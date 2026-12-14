// The assistant sets Off Grid AI up on the phone: skills here, and connectors when Pro adds them.
// Every change shows a card in the open chat and waits for Set it up. The rules and the card's
// words are @offgrid/self-setup, the same as Desktop.

import {
  checkSetupChange,
  describeSetupChange,
  isSelfSetupTool,
  selfSetupToolSchemas,
  type SetupChange,
} from '@offgrid/self-setup';
import type { ToolExtension } from '../tools/extensions';
import type { ToolCall, ToolResult } from '../tools/types';
import { askOnPhone } from './setupAsks';
import { listPhoneSkills, useSkillStore } from './skillStore';

/** Connectors, when Pro is on: Pro owns the store and the sign-in. */
export interface SetupConnectorsPort {
  list(): { name: string; url: string }[];
  /** Add it and connect once; the sign-in opens in the browser when the server needs one. */
  add(c: { name: string; url: string }): Promise<{ ok: boolean; tools: number; error?: string }>;
  remove(name: string): boolean;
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
    const yes = await askOnPhone(describeSetupChange(checked.value));
    if (!yes) return result(call, 'The person said no. Nothing changed.', started);
    return result(call, await apply(checked.value), started);
  },
};
