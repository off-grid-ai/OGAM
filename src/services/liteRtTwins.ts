import { liteRtNpuSocOf } from '@ogai/react-native';

/** Of the models a person has, the ones that are the same model in another file, which a speed test compares. */

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

interface ModelFileOnPhone { fileName: string; engine?: string }

/** The base model's name key, shared by an NPU build's catalog name and its CPU twin's file name:
 *  "Gemma 3 1B (Tensor NPU)" and "gemma-3-1b-it-Q4_0.gguf" both contain "gemma31b". */
export const liteRtBaseKey = (displayName: string): string => squash(displayName.replace(/\(.*\)/, ''));

/** The CPU twin of an NPU build: the same base model, not itself an NPU build; a GGUF before a portable LiteRT file. */
export function liteRtCpuTwin<T extends ModelFileOnPhone>(baseKey: string, self: T, downloaded: readonly T[]): T | null {
  if (!baseKey) return null;
  const twins = downloaded.filter(other =>
    other !== self && liteRtNpuSocOf(other.fileName) === null && squash(other.fileName).includes(baseKey));
  return twins.find(other => other.engine !== 'litert') ?? twins[0] ?? null;
}

/** The portable LiteRT build (one the GPU runs) of the same base model as a GGUF.
 *  `baseKeyOf` gives a LiteRT file's base key from its catalog name ('' when it has none). */
export function liteRtGpuTwin<T extends ModelFileOnPhone>(self: T, downloaded: readonly T[], baseKeyOf: (file: T) => string): T | null {
  if (self.engine === 'litert') return null;
  const name = squash(self.fileName);
  return downloaded.find(other => {
    if (other === self || other.engine !== 'litert' || liteRtNpuSocOf(other.fileName) !== null) return false;
    const key = baseKeyOf(other);
    return key !== '' && name.includes(key);
  }) ?? null;
}
