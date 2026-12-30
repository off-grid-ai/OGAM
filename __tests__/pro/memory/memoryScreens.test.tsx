/**
 * The phone's To-dos, People and Day screens: what your computer knows, shown here; what you change
 * here goes into Sync for your computer.
 *
 * Ours runs for real: the screens, the memory store, Sync's state service and React Navigation.
 * Faked: SQLite (a real one kept in memory) and the phone's TCP module.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { MEMORY_DAY_ENTITY, MEMORY_PERSON_ENTITY, MEMORY_TODO_ENTITY } from '@offgrid/sync';
import { useMemoryStore, listPeople, listSuggestions, listTodos } from '../../../pro/memory/memoryStore';
import { addDays, dayKey, endOfDay } from '../../../pro/memory/dueDate';
import { stateSyncService } from '../../../pro/sync/stateSyncService';
import { withNavigatorRoutes } from '../../harness/realNavigation';
import { TodosScreen } from '../../../pro/ui/MemoryScreens/TodosScreen';
import { PeopleScreen } from '../../../pro/ui/MemoryScreens/PeopleScreen';
import { PersonScreen } from '../../../pro/ui/MemoryScreens/PersonScreen';
import { DayScreen } from '../../../pro/ui/MemoryScreens/DayScreen';

// The Sync header button reaches the TCP module at import time. Stood in so the screens run off a
// device; nothing here depends on a socket.
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

jest.mock('@op-engineering/op-sqlite', () =>
  require('../../harness/sqliteFake').realSqliteModule({ only: ['offgrid-sync.sqlite'] }),
);
jest.unmock('@react-navigation/native');

type Routes = Parameters<typeof withNavigatorRoutes>[1];
/** The screen as the Pro tab opens it: its back arrow returns to the Pro tab. */
const inNav = (screen: React.ReactElement, routes: Routes = {}) =>
  render(withNavigatorRoutes(screen, { openedFrom: 'Pro', ...routes }));

const put = (entity: typeof MEMORY_TODO_ENTITY | typeof MEMORY_PERSON_ENTITY | typeof MEMORY_DAY_ENTITY, id: string, fields: Record<string, unknown>) =>
  act(() => {
    useMemoryStore.getState().put(entity, id, fields);
  });
const todo = (id: string) => listTodos().find(t => t.id === id);
const days = (n: number) => endOfDay(addDays(new Date(), n));

beforeAll(async () => {
  await stateSyncService.start();
  await stateSyncService.whenReady();
});
afterAll(() => stateSyncService.stop());
beforeEach(() => {
  useMemoryStore.setState({ records: {} });
});

describe('To-dos on the phone', () => {
  it('says where to-dos come from when there are none, and an empty box adds nothing', () => {
    const screen = inNav(<TodosScreen />);
    expect(screen.getByTestId('todos-empty')).toBeTruthy();
    // No computer is paired, so nothing can arrive: the way to pair is right there.
    expect(screen.getByTestId('todos-empty-pair')).toBeTruthy();
    fireEvent.press(screen.getByTestId('todo-add'));
    expect(listTodos()).toEqual([]);
  });

  it('groups open to-dos by when they are due, and keeps done ones apart', () => {
    put(MEMORY_TODO_ENTITY, 'late', { text: 'Late', status: 'open', due_at: days(-2) });
    put(MEMORY_TODO_ENTITY, 'now', { text: 'Now', status: 'open', due_at: days(0) });
    put(MEMORY_TODO_ENTITY, 'next', { text: 'Next', status: 'open', due_at: days(5) });
    put(MEMORY_TODO_ENTITY, 'any', { text: 'Any time', status: 'open' });
    put(MEMORY_TODO_ENTITY, 'old', { text: 'Old', status: 'done' });
    const screen = inNav(<TodosScreen />);
    expect(screen.getAllByTestId(/^section-/).map(n => n.props.testID)).toEqual([
      'section-overdue', 'section-today', 'section-later', 'section-none',
    ]);
    expect(screen.queryByTestId('todo-old')).toBeNull();
    fireEvent.press(screen.getByTestId('todos-tab-done'));
    expect(screen.getByTestId('todo-old')).toBeTruthy();
    expect(screen.queryByTestId('todo-now')).toBeNull();
  });

  it('adds, ticks, deletes and brings back a to-do, and each change goes to Sync', () => {
    const ops = stateSyncService.opCount();
    put(MEMORY_TODO_ENTITY, 'pc', { text: 'Send the deck', status: 'open', entity_name: 'Priya' });
    const screen = inNav(<TodosScreen />);

    fireEvent.changeText(screen.getByTestId('todo-input'), 'Call the bank');
    fireEvent(screen.getByTestId('todo-input'), 'submitEditing');
    expect(screen.getByText('Call the bank')).toBeTruthy();
    expect(screen.getByTestId('todo-input').props.value).toBe('');

    fireEvent.press(screen.getByTestId('todo-toggle-pc'));
    expect(todo('pc')?.status).toBe('done');
    fireEvent.press(screen.getByTestId('todos-tab-done'));
    expect(screen.getByTestId('todo-toggle-pc').props.accessibilityState).toEqual({ checked: true });
    fireEvent.press(screen.getByTestId('todo-toggle-pc'));
    expect(todo('pc')?.status).toBe('open');

    fireEvent.press(screen.getByTestId('todos-tab-open'));
    fireEvent.press(screen.getByTestId('todo-open-pc'));
    fireEvent.press(screen.getByTestId('todo-sheet-remove'));
    expect(todo('pc')).toBeUndefined();
    fireEvent.press(screen.getByTestId('todo-undo'));
    expect(todo('pc')?.status).toBe('open');
    expect(screen.queryByTestId('todo-undo-bar')).toBeNull();
    expect(stateSyncService.opCount()).toBe(ops + 5);
  });

  it('opens a to-do to change its words, day and person, with names from People', () => {
    put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya Nair', type: 'Person' });
    put(MEMORY_TODO_ENTITY, 'a', {
      text: 'Send deck', status: 'open', source_app: 'Slack', source_summary: 'Priya asked for it in #design.',
    });
    const screen = inNav(<TodosScreen />);
    fireEvent.press(screen.getByTestId('todo-open-a'));
    expect(screen.getByTestId('todo-source')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('todo-text'), 'Send the deck');
    fireEvent.press(screen.getByTestId('todo-due-tomorrow'));
    fireEvent(screen.getByTestId('todo-person'), 'focus');
    fireEvent.changeText(screen.getByTestId('todo-person'), 'pri');
    fireEvent.press(screen.getByTestId('todo-person-p'));
    fireEvent.press(screen.getByTestId('todo-save'));
    expect(todo('a')).toMatchObject({ text: 'Send the deck', person: 'Priya Nair', dueAt: days(1) });

    // A day from the calendar, then none.
    fireEvent.press(screen.getByTestId('todo-open-a'));
    fireEvent.press(screen.getByTestId('todo-due-pick'));
    fireEvent.press(screen.getByTestId('month-next'));
    // The calendar opens on the to-do's day, tomorrow, which on a month's last day is already the next month.
    const due = new Date(days(1));
    const next = new Date(due.getFullYear(), due.getMonth() + 1, 15);
    fireEvent.press(screen.getByTestId(`month-day-${dayKey(next)}`));
    fireEvent.press(screen.getByTestId('todo-save'));
    expect(todo('a')?.dueAt).toBe(endOfDay(next));
    fireEvent.press(screen.getByTestId('todo-open-a'));
    fireEvent.press(screen.getByTestId('todo-due-none'));
    fireEvent.press(screen.getByTestId('todo-save'));
    expect(todo('a')?.dueAt).toBeNull();
  });

  it('asks about what your computer noticed: keep it or dismiss it, with Undo', () => {
    put(MEMORY_TODO_ENTITY, 's1', { text: 'Book the flight', status: 'suggested', created_at: 2 });
    put(MEMORY_TODO_ENTITY, 's2', { text: 'Reply to Tom', status: 'suggested', created_at: 1 });
    const screen = inNav(<TodosScreen />);
    expect(screen.queryByTestId('todo-s1')).toBeNull();
    fireEvent.press(screen.getByTestId('todos-tab-suggested'));
    fireEvent.press(screen.getByTestId('todo-keep-s1'));
    expect(todo('s1')?.status).toBe('open');
    fireEvent.press(screen.getByTestId('todo-dismiss-s2'));
    expect(listSuggestions()).toEqual([]);
    fireEvent.press(screen.getByTestId('todo-undo'));
    expect(listSuggestions().map(t => t.id)).toEqual(['s2']);
  });

  it('opens the one to-do Search asked for', () => {
    put(MEMORY_TODO_ENTITY, 'a', { text: 'Send deck', status: 'open' });
    const screen = inNav(<TodosScreen />, { params: { open: 'a' } });
    expect(screen.getByTestId('todo-text').props.value).toBe('Send deck');
  });
});

describe('People on the phone', () => {
  const people = () => {
    put(MEMORY_PERSON_ENTITY, 'a', { name: 'Priya Nair', type: 'Person', summary: 'Design lead' });
    put(MEMORY_PERSON_ENTITY, 'b', { name: 'Acme', type: 'Company' });
    put(MEMORY_PERSON_ENTITY, 'c', { name: 'Launch', type: 'Project' });
    put(MEMORY_PERSON_ENTITY, 'd', { name: 'Mystery' });
  };

  it('groups people, companies and projects, and searches them', () => {
    people();
    const screen = inNav(<PeopleScreen />);
    expect(screen.getAllByTestId(/^section-/).map(n => n.props.testID)).toEqual([
      'section-people', 'section-companies', 'section-projects', 'section-other',
    ]);
    fireEvent.changeText(screen.getByTestId('people-search'), 'design');
    expect(screen.getByTestId('person-a')).toBeTruthy();
    expect(screen.queryByTestId('person-b')).toBeNull();
    fireEvent.changeText(screen.getByTestId('people-search'), 'zzz');
    expect(screen.getByTestId('people-empty')).toBeTruthy();
  });

  it('says where they come from when there are none', () => {
    expect(inNav(<PeopleScreen />).getByTestId('people-empty')).toBeTruthy();
  });

  it('opens a person: what is known, their to-dos and the days they came up', async () => {
    people();
    const today = dayKey(new Date());
    put(MEMORY_TODO_ENTITY, 'hers', { text: 'Send Priya the lease', status: 'open', entity_name: 'Priya Nair' });
    put(MEMORY_TODO_ENTITY, 'other', { text: 'Someone else', status: 'open', entity_name: 'Acme' });
    put(MEMORY_DAY_ENTITY, String(today), { text: 'Reviewed the menu with Priya.' });
    const screen = inNav(<PeopleScreen />, { screens: { Person: PersonScreen }, destinations: ['Day', 'Search'] });
    fireEvent.press(screen.getByTestId('person-a'));
    expect((await screen.findByTestId('person-summary')).props.children).toBe('Design lead');
    expect(screen.getByTestId('todo-hers')).toBeTruthy();
    expect(screen.queryByTestId('todo-other')).toBeNull();
    fireEvent.press(screen.getByTestId('todo-toggle-hers'));
    expect(todo('hers')?.status).toBe('done');

    fireEvent.press(screen.getByTestId('person-kind'));
    fireEvent.press(screen.getByTestId('person-kind-Company'));
    expect(listPeople().find(p => p.id === 'a')?.type).toBe('Company');
    fireEvent.press(screen.getByTestId('person-kind'));
    fireEvent.press(screen.getByTestId('person-kind-Person'));

    fireEvent.press(screen.getByTestId(`person-day-${today}`));
    expect(await screen.findByTestId('route-Day')).toBeTruthy();
  });

  it('a person removed on your computer says so', () => {
    expect(inNav(<PersonScreen />, { params: { id: 'gone' } }).getByTestId('person-gone')).toBeTruthy();
  });
});

describe('Day on the phone', () => {
  const today = dayKey(new Date());
  const yesterday = dayKey(addDays(new Date(), -1));

  it('shows one day at a time, steps over empty ones, and jumps from the calendar', () => {
    put(MEMORY_DAY_ENTITY, String(today), { text: 'Wrote the launch plan' });
    put(MEMORY_DAY_ENTITY, '20200101', { text: 'Long ago' });
    put(MEMORY_DAY_ENTITY, 'not-a-day', { text: 'Ignored' });
    put(MEMORY_DAY_ENTITY, '20200102', { text: '  ' });
    const screen = inNav(<DayScreen />);
    expect(screen.getByTestId('day-journal').props.children).toBe('Wrote the launch plan');
    expect(screen.getByTestId('day-later').props.accessibilityState?.disabled ?? screen.getByTestId('day-later').props.disabled).toBeTruthy();
    fireEvent.press(screen.getByTestId('day-earlier'));
    expect(screen.getByTestId('day-20200101')).toBeTruthy();
    expect(screen.getByTestId('day-journal').props.children).toBe('Long ago');
    fireEvent.press(screen.getByTestId('day-later'));
    expect(screen.getByTestId(`day-${today}`)).toBeTruthy();

    fireEvent.press(screen.getByTestId('day-pick'));
    fireEvent.press(screen.getByTestId(`month-day-${today}`));
    expect(screen.getByTestId('day-journal').props.children).toBe('Wrote the launch plan');
  });

  it('today carries what is due and overdue, to tick there; a past day shows only its own', () => {
    put(MEMORY_DAY_ENTITY, String(yesterday), { text: 'Yesterday' });
    put(MEMORY_TODO_ENTITY, 'due', { text: 'Pay rent', status: 'open', due_at: days(0) });
    put(MEMORY_TODO_ENTITY, 'late', { text: 'Late one', status: 'open', due_at: days(-1) });
    put(MEMORY_TODO_ENTITY, 'later', { text: 'Next year', status: 'open', due_at: days(400) });
    put(MEMORY_TODO_ENTITY, 'none', { text: 'Whenever', status: 'open' });
    const screen = inNav(<DayScreen />);
    expect(screen.getAllByTestId(/^todo-(due|late|later|none)$/).map(n => n.props.testID)).toEqual(['todo-late', 'todo-due']);
    expect(screen.getByTestId('day-unwritten')).toBeTruthy();
    fireEvent.press(screen.getByTestId('todo-toggle-due'));
    expect(todo('due')?.status).toBe('done');
    fireEvent.press(screen.getByTestId('day-earlier'));
    expect(screen.queryByTestId('todo-due')).toBeNull();
    expect(screen.getByTestId('todo-late')).toBeTruthy();
  });

  it('names who was in it, each opening their page', async () => {
    put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya Nair', type: 'Person' });
    put(MEMORY_DAY_ENTITY, String(today), { text: 'Reviewed the menu with Priya.' });
    const screen = inNav(<DayScreen />, { screens: { Person: PersonScreen } });
    fireEvent.press(screen.getByTestId('day-person-p'));
    expect(await screen.findByTestId('person-screen')).toBeTruthy();
  });

  it('opens To-dos and People, with how many each holds', async () => {
    put(MEMORY_TODO_ENTITY, 'a', { text: 'Pay rent', status: 'open' });
    put(MEMORY_TODO_ENTITY, 'b', { text: 'Old one', status: 'done' });
    put(MEMORY_PERSON_ENTITY, 'p', { name: 'Priya', type: 'Person' });
    for (const [link, route] of [['day-open-todos', 'Actions'], ['day-open-people', 'Entities']] as const) {
      const screen = inNav(<DayScreen />, { destinations: ['Actions', 'Entities'] });
      expect(screen.getByTestId(link).props.accessibilityLabel).toMatch(/1/);
      fireEvent.press(screen.getByTestId(link));
      expect(await screen.findByTestId(`route-${route}`)).toBeTruthy();
      screen.unmount();
    }
  });

  it('says the computer writes the day when there is none', () => {
    const screen = inNav(<DayScreen />);
    expect(screen.getByTestId('day-empty')).toBeTruthy();
    expect(screen.queryByTestId('day-due')).toBeNull();
  });

  it('every screen goes back from its header', async () => {
    for (const Screen of [TodosScreen, PeopleScreen, DayScreen]) {
      const screen = inNav(<Screen />);
      fireEvent.press(await screen.findByLabelText(/back/i));
      await screen.findByTestId('route-Pro');
      screen.unmount();
    }
  });
});
