/**
 * Self setup on the phone: the assistant changes skills (and Pro connectors) only after the person
 * taps Set it up on the card. The card store, skill store and shared rules are real; AsyncStorage
 * is the jest in-memory mock.
 */
import { connectorOfferFor, offerConnectorFromMessage, selfSetupExtension, setSetupConnectorsPort, type SetupConnectorsPort } from '../../../../src/services/selfSetup/selfSetupExtension';
import { answerSetupAsk, declineSetupAsks, useSetupAsks } from '../../../../src/services/selfSetup/setupAsks';
import { listPhoneSkills, skillForMessage, useSkillStore } from '../../../../src/services/selfSetup/skillStore';

const call = (name: string, args: Record<string, unknown>) => ({ id: 'c1', name, arguments: args });

/** Run a tool and answer the card it shows (or none). */
async function run(name: string, args: Record<string, unknown>, yes?: boolean): Promise<string> {
  const pending = selfSetupExtension.execute(call(name, args));
  await Promise.resolve();
  const ask = useSetupAsks.getState().asks[0];
  if (ask && yes !== undefined) answerSetupAsk(ask.id, yes);
  return (await pending).content;
}

function connectors(ok = true): SetupConnectorsPort & { rows: { name: string; url: string }[] } {
  const rows: { name: string; url: string }[] = [];
  return {
    rows,
    list: () => rows,
    add: async c => {
      rows.push(c);
      return ok ? { ok: true, tools: 3 } : { ok: false, tools: 0 };
    },
    remove: name => {
      const i = rows.findIndex(r => r.name === name);
      if (i < 0) return false;
      rows.splice(i, 1);
      return true;
    },
    known: () => [{ name: 'Notion', url: 'https://mcp.notion.com/mcp' }],
  };
}

beforeEach(() => {
  useSkillStore.setState({ files: {} });
  useSetupAsks.setState({ asks: [] });
  setSetupConnectorsPort(null);
});

describe('phone self setup', () => {
  it('adds a skill after Set it up, and /name runs it', async () => {
    const out = await run('save_skill', { name: 'Review', description: 'Review a diff', instructions: 'Read it twice.' }, true);
    expect(out).toBe('Added the Review skill. Use it with /Review.');
    expect(listPhoneSkills().map(s => s.name)).toEqual(['Review']);
    expect(skillForMessage('/review this diff')).toEqual({ skill: expect.objectContaining({ instructions: 'Read it twice.' }), rest: 'this diff' });
    expect(useSetupAsks.getState().asks).toEqual([]);
  });

  it('updates a skill in place and removes it by any case', async () => {
    await run('save_skill', { name: 'Review', description: 'a', instructions: 'b' }, true);
    expect(await run('save_skill', { name: 'review', description: 'c', instructions: 'd' }, true)).toBe('Updated the review skill. Use it with /review.');
    expect(listPhoneSkills()).toHaveLength(1);
    expect(await run('remove_skill', { name: 'REVIEW' }, true)).toBe('Removed the review skill.');
    expect(listPhoneSkills()).toEqual([]);
  });

  it('changes nothing on Not now, or when the reply stops', async () => {
    expect(await run('save_skill', { name: 'A', description: 'a', instructions: 'b' }, false)).toMatch(/said no/);
    const pending = selfSetupExtension.execute(call('save_skill', { name: 'B', description: 'a', instructions: 'b' }));
    await Promise.resolve();
    declineSetupAsks();
    expect((await pending).content).toMatch(/said no/);
    expect(listPhoneSkills()).toEqual([]);
    expect(answerSetupAsk('gone', true)).toBe(false);
  });

  it('refuses a change the rules refuse, with no card', async () => {
    expect(await run('remove_skill', { name: 'Nope' })).toMatch(/No skill named Nope/);
    expect(useSetupAsks.getState().asks).toEqual([]);
  });

  it('reports a skill gone between the card and the yes', async () => {
    await run('save_skill', { name: 'A', description: 'a', instructions: 'b' }, true);
    const pending = selfSetupExtension.execute(call('remove_skill', { name: 'A' }));
    await Promise.resolve();
    useSkillStore.setState({ files: {} });
    answerSetupAsk(useSetupAsks.getState().asks[0]!.id, true);
    expect((await pending).content).toBe('No skill named A.');
  });

  it('needs Pro for connectors, and has no programs on the phone', async () => {
    expect(await run('add_connector', { name: 'GitHub', url: 'https://g.dev' })).toMatch(/need Off Grid AI Pro/);
    expect(await run('add_connector', { name: 'Files', command: 'npx' })).not.toMatch(/Added/);
  });

  it('adds and removes a Pro connector, and says when it did not connect', async () => {
    const port = connectors();
    setSetupConnectorsPort(port);
    expect(await run('add_connector', { name: 'GitHub', url: 'https://g.dev' }, true)).toBe('Added GitHub. It offers 3 tools.');
    expect(await run('remove_connector', { name: 'github' }, true)).toBe('No connector named github.');
    expect(await run('remove_connector', { name: 'GitHub' }, true)).toBe('Removed GitHub.');
    const failing = connectors(false);
    setSetupConnectorsPort(failing);
    expect(await run('add_connector', { name: 'Linear', url: 'https://l.dev' }, true)).toMatch(/did not connect: no answer/);
    failing.add = async () => ({ ok: true, tools: 1 });
    expect(await run('add_connector', { name: 'One', url: 'https://o.dev' }, true)).toBe('Added One. It offers 1 tool.');
    failing.add = async () => ({ ok: false, tools: 0, error: 'sign-in cancelled' });
    expect(await run('add_connector', { name: 'Two', url: 'https://t.dev' }, true)).toMatch(/did not connect: sign-in cancelled/);
  });

  it('a connector added while Pro ends reports Pro is needed', async () => {
    setSetupConnectorsPort(connectors());
    const pending = selfSetupExtension.execute(call('add_connector', { name: 'G', url: 'https://g.dev' }));
    await Promise.resolve();
    setSetupConnectorsPort(null);
    answerSetupAsk(useSetupAsks.getState().asks[0]!.id, true);
    expect((await pending).content).toMatch(/need Off Grid AI Pro/);
    setSetupConnectorsPort(connectors());
    const removing = selfSetupExtension.execute(call('remove_connector', { name: 'G' }));
    await Promise.resolve();
    expect(useSetupAsks.getState().asks).toEqual([]);
    expect((await removing).content).toMatch(/No connector named G/);
  });

  it('lists what is set up, and is a tool extension with no text calls', async () => {
    expect(await run('list_setup', {})).toBe('Connectors:\n- none\nSkills:\n- none');
    setSetupConnectorsPort(connectors());
    await run('add_connector', { name: 'GitHub', url: 'https://g.dev' }, true);
    await run('save_skill', { name: 'Review', description: 'Review a diff', instructions: 'b' }, true);
    expect(await run('list_setup', {})).toBe('Connectors:\n- GitHub: https://g.dev/\nSkills:\n- /Review: Review a diff');
    expect(selfSetupExtension.canHandle('save_skill')).toBe(true);
    expect(selfSetupExtension.canHandle('web_search')).toBe(false);
    expect(selfSetupExtension.getOpenAISchemas!().map((s: { function: { name: string } }) => s.function.name)).toContain('save_skill');
    expect(selfSetupExtension.getSystemPromptHint()).toMatch(/Never ask for keys/);
    expect(selfSetupExtension.parseToolCalls('x')).toEqual([]);
    expect(selfSetupExtension.stripFromVisibleText('x')).toBe('x');
    expect(selfSetupExtension.enabledToolCount()).toBe(0);
    await run('save_skill', { name: 'Alpha', description: 'First', instructions: 'b' }, true);
    expect(listPhoneSkills().map(s => s.name)).toEqual(['Alpha', 'Review']);
    expect((await selfSetupExtension.execute({ name: 'remove_skill' } as never)).content).toMatch(/name/i);
    expect(useSkillStore.getState().remove('nope')).toBe(false);
    expect(skillForMessage('hello')).toBeNull();
    expect(skillForMessage('/unknown x')).toBeNull();
  });

  describe('a message that asks for a known connector', () => {
    it('shows the card from the app, and Set it up adds it', async () => {
      const port = connectors();
      setSetupConnectorsPort(port);
      const pending = offerConnectorFromMessage('Add the Notion connector so you can read my pages');
      await Promise.resolve();
      const ask = useSetupAsks.getState().asks[0];
      expect(ask.title).toBe('Add the Notion connector');
      answerSetupAsk(ask.id, true);
      expect(await pending).toBe('Added Notion. It offers 3 tools.');
      expect(port.rows).toEqual([{ name: 'Notion', url: 'https://mcp.notion.com/mcp' }]);
    });

    it('Not now changes nothing', async () => {
      const port = connectors();
      setSetupConnectorsPort(port);
      const pending = offerConnectorFromMessage('connect notion');
      await Promise.resolve();
      answerSetupAsk(useSetupAsks.getState().asks[0].id, false);
      expect(await pending).toBeNull();
      expect(port.rows).toEqual([]);
    });

    it('names the connector the reply should point at, and none once it is added', () => {
      const port = connectors();
      setSetupConnectorsPort(port);
      expect(connectorOfferFor('please connect Notion')?.name).toBe('Notion');
      port.rows.push({ name: 'Notion', url: 'https://mcp.notion.com/mcp' });
      expect(connectorOfferFor('please connect Notion')).toBeUndefined();
    });

    it('offers nothing for an unknown name, an added one, or without Pro', async () => {
      expect(await offerConnectorFromMessage('Add the Notion connector')).toBeNull();
      const port = connectors();
      setSetupConnectorsPort(port);
      expect(await offerConnectorFromMessage('Add the Docs connector')).toBeNull();
      port.rows.push({ name: 'Notion', url: 'https://mcp.notion.com/mcp' });
      expect(await offerConnectorFromMessage('Add Notion')).toBeNull();
      expect(useSetupAsks.getState().asks).toEqual([]);
    });

    it('the model asking for the same card while it is open does not show a second one', async () => {
      setSetupConnectorsPort(connectors());
      const first = offerConnectorFromMessage('Add Notion');
      await Promise.resolve();
      const out = await selfSetupExtension.execute(call('add_connector', { name: 'Notion', url: 'https://mcp.notion.com/mcp' }));
      expect(out.content).toBe('The person already has this card open. Wait for their answer.');
      expect(useSetupAsks.getState().asks).toHaveLength(1);
      declineSetupAsks();
      expect(await first).toBeNull();
    });
  });
});
