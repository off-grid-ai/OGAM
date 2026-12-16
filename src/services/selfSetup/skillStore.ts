// Skills on the phone: the same SKILL.md text Desktop keeps in its skills folder, so a skill reads
// the same on both. Kept on this phone.

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseSkill, serializeSkill, slugify, type Skill } from '@offgrid/self-setup';

interface SkillState {
  /** slug -> SKILL.md text */
  files: Record<string, string>;
  save: (skill: { name: string; description: string; instructions: string; originalName?: string }) => Skill;
  remove: (name: string) => boolean;
}

export const useSkillStore = create<SkillState>()(
  persist(
    (set, get) => ({
      files: {},
      save: skill => {
        const files = { ...get().files };
        if (skill.originalName) delete files[slugify(skill.originalName)];
        const md = serializeSkill(skill);
        files[slugify(skill.name)] = md;
        set({ files });
        return parseSkill(md, skill.name);
      },
      remove: name => {
        const slug = slugify(name);
        if (!(slug in get().files)) return false;
        const files = { ...get().files };
        delete files[slug];
        set({ files });
        return true;
      },
    }),
    { name: 'offgrid-skills', storage: createJSONStorage(() => AsyncStorage) },
  ),
);

/** Every skill, by name. */
export function listPhoneSkills(): Skill[] {
  return Object.entries(useSkillStore.getState().files)
    .map(([slug, md]) => parseSkill(md, slug))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The skill a message names with /name at its start, and the rest of the message. */
export function skillForMessage(text: string): { skill: Skill; rest: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const space = trimmed.search(/\s/);
  const name = space < 0 ? trimmed.slice(1) : trimmed.slice(1, space);
  if (!name) return null;
  const skill = listPhoneSkills().find(s => slugify(s.name) === slugify(name));
  return skill ? { skill, rest: space < 0 ? '' : trimmed.slice(space).trim() } : null;
}
