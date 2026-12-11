/**
 * The phone's Actions, Entities and Day screens: what your computer knows, shown here; a to-do
 * added or ticked here goes into Sync for your computer.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { NavigationContainer } from '@react-navigation/native';
import { MEMORY_DAY_ENTITY, MEMORY_PERSON_ENTITY, MEMORY_TODO_ENTITY } from '@offgrid/sync';
import { useMemoryStore, listTodos } from '../../../pro/memory/memoryStore';
import { stateSyncService } from '../../../pro/sync/stateSyncService';
import { TodosScreen } from '../../../pro/ui/MemoryScreens/TodosScreen';
import { PeopleScreen } from '../../../pro/ui/MemoryScreens/PeopleScreen';
import { DayScreen, dayKey, dayLabel } from '../../../pro/ui/MemoryScreens/DayScreen';

// The Sync header button reaches the TCP module at import time. Stood in so the screens run off a
// device; nothing here depends on a socket.
jest.mock('react-native-tcp-socket', () => {
  const { createNativeTcpBoundary } = require('../../utils/nativeSyncBoundaries');
  return { __esModule: true, default: createNativeTcpBoundary() };
});

const inNav = (screen: React.ReactElement) => render(<NavigationContainer>{screen}</NavigationContainer>);

// Each screen's back arrow goes back.
const mockGoBack = jest.fn();
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ ...jest.requireActual('@react-navigation/native').useNavigation(), goBack: mockGoBack }),
}));

let recordMutation: jest.SpyInstance;
beforeEach(() => {
  useMemoryStore.setState({ records: {} });
  recordMutation = jest.spyOn(stateSyncService, 'recordMutation').mockImplementation(() => undefined as never);
});
afterEach(() => recordMutation.mockRestore());

describe('Actions on the phone', () => {
  it('says where to-dos come from when there are none', () => {
    const screen = inNav(<TodosScreen />);
    expect(screen.getByTestId('todos-empty')).toBeTruthy();
    // An empty box adds nothing.
    fireEvent.press(screen.getByTestId('todo-add'));
    expect(listTodos()).toEqual([]);
  });

  it('adds, ticks and removes a to-do, and each change goes to Sync', () => {
    useMemoryStore.getState().put(MEMORY_TODO_ENTITY, 'pc', {
      text: 'Send the deck', status: 'open', entity_name: 'Priya', due: 'Friday',
    });
    const screen = inNav(<TodosScreen />);
    expect(screen.getByText('Priya · Friday')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('todo-input'), 'Call the bank');
    fireEvent(screen.getByTestId('todo-input'), 'submitEditing');
    expect(screen.getByText('Call the bank')).toBeTruthy();
    expect(screen.getByTestId('todo-input').props.value).toBe('');

    fireEvent.press(screen.getByTestId('todo-toggle-pc'));
    expect(listTodos().find(t => t.id === 'pc')?.status).toBe('done');
    expect(screen.getByTestId('todo-toggle-pc').props.accessibilityState).toEqual({ checked: true });
    fireEvent.press(screen.getByTestId('todo-toggle-pc'));
    expect(listTodos().find(t => t.id === 'pc')?.status).toBe('open');

    fireEvent.press(screen.getByTestId('todo-remove-pc'));
    expect(screen.queryByText('Send the deck')).toBeNull();
    expect(recordMutation).toHaveBeenCalledTimes(4);
  });
});

describe('Entities on the phone', () => {
  it('lists people and things, and searches them', () => {
    const store = useMemoryStore.getState();
    store.put(MEMORY_PERSON_ENTITY, 'a', { name: 'Priya', type: 'Person', summary: 'Design lead' });
    store.put(MEMORY_PERSON_ENTITY, 'b', { name: 'Acme', type: 'Company' });
    const screen = inNav(<PeopleScreen />);
    expect(screen.getByText('Design lead')).toBeTruthy();
    expect(screen.getByText('Acme')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('people-search'), 'design');
    expect(screen.queryByText('Acme')).toBeNull();
    fireEvent.changeText(screen.getByTestId('people-search'), 'zzz');
    expect(screen.getByText('Nothing matches your search.')).toBeTruthy();
  });

  it('says where they come from when there are none', () => {
    expect(inNav(<PeopleScreen />).getByText(/your computer learns about/)).toBeTruthy();
  });
});

describe('Day on the phone', () => {
  it('shows the latest journals and what is due today, newest first', () => {
    const today = dayKey(new Date());
    const store = useMemoryStore.getState();
    store.put(MEMORY_DAY_ENTITY, String(today), { text: 'Wrote the launch plan' });
    store.put(MEMORY_DAY_ENTITY, '20200101', { text: 'Long ago' });
    store.put(MEMORY_DAY_ENTITY, 'not-a-day', { text: 'Ignored' });
    store.put(MEMORY_DAY_ENTITY, '20200102', { text: '  ' });
    store.put(MEMORY_DAY_ENTITY, '20200103', {});
    store.put(MEMORY_TODO_ENTITY, 'due', { text: 'Pay rent', status: 'open', due_at: Date.now() });
    store.put(MEMORY_TODO_ENTITY, 'later', { text: 'Next year', status: 'open', due_at: Date.now() + 400 * 86400000 });
    store.put(MEMORY_TODO_ENTITY, 'none', { text: 'Whenever', status: 'open' });
    const screen = inNav(<DayScreen />);
    expect(screen.getByText('• Pay rent')).toBeTruthy();
    expect(screen.queryByText('• Next year')).toBeNull();
    expect(screen.getByText('Wrote the launch plan')).toBeTruthy();
    expect(screen.queryByText('Ignored')).toBeNull();
    const order = screen.getAllByTestId(/^day-\d+$/).map(n => n.props.testID);
    expect(order).toEqual([`day-${today}`, 'day-20200101']);
  });

  it('says the computer writes the day when there is none', () => {
    const screen = inNav(<DayScreen />);
    expect(screen.getByTestId('day-empty')).toBeTruthy();
    expect(screen.queryByTestId('day-due')).toBeNull();
  });

  it('every screen goes back from its header', () => {
    for (const Screen of [TodosScreen, PeopleScreen, DayScreen]) {
      const screen = inNav(<Screen />);
      fireEvent.press(screen.getByLabelText(/back/i));
      screen.unmount();
    }
    expect(mockGoBack).toHaveBeenCalledTimes(3);
  });

  it('files a day under its date', () => {
    expect(dayKey(new Date(2026, 11, 11))).toBe(20261211);
    expect(dayLabel(20261211)).toMatch(/11/);
  });
});
