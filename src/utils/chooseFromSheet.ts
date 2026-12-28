import { create } from 'zustand';

/** One row of a choice sheet. */
export interface SheetChoice<Id extends string = string> {
  id: Id;
  label: string;
  /** A Feather icon name. */
  icon: string;
}

export interface SheetQuestion<Id extends string = string> {
  title: string;
  note?: string;
  choices: SheetChoice<Id>[];
  /** Fixed name for analytics (AppSheet `sheet`). */
  sheet: string;
}

interface OpenQuestion {
  question: SheetQuestion;
  answer: (id: string | null) => void;
}

/** The open question, and the mounted hosts: the newest shows it (see ChoiceSheetHost). */
export const useOpenQuestion = create<{ open: OpenQuestion | null; hosts: string[] }>(() => ({ open: null, hosts: [] }));

/**
 * Ask with the app's bottom sheet from code that has no sheet of its own. Resolves the picked row once the
 * sheet has gone (iOS can't open a picker or another sheet over a closing one), or null when it is dismissed.
 */
export function chooseFromSheet<Id extends string>(question: SheetQuestion<Id>): Promise<Id | null> {
  useOpenQuestion.getState().open?.answer(null);
  return new Promise(resolve => {
    useOpenQuestion.setState({ open: { question, answer: id => resolve(id as Id | null) } });
  });
}
