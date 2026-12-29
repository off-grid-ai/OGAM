/**
 * Remembers what the app was loading when it died, so it is not tried the same way again.
 *
 * A load writes a marker before native init and clears it when init returns. If a later launch finds
 * the marker, the app died during that load, and what it was loading joins the crashed list.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

/** A full disk (POSIX 28 on iPhone) must never fail a load: the guard is best effort. */
const ignore = (): undefined => undefined;

/** This launch: a marker written by this launch is a load still running, not a death. */
const LAUNCH = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function readJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export interface LoadCrashGuard {
  /** What died loading, in any earlier launch. */
  crashed(): Promise<string[]>;
  /** Native init is about to start. */
  started(modelPath: string): Promise<void>;
  /** Native init returned, loaded or failed: the app survived it. */
  ended(): Promise<void>;
  /** It died where the app could see it happen (a chip tried in its own process). */
  died(modelPath: string): Promise<void>;
  /** Try everything again. True when there was something to forget. */
  forget(): Promise<boolean>;
}

export function loadCrashGuard(inFlightKey: string, crashedKey: string): LoadCrashGuard {
  const crashed = async (): Promise<string[]> => {
    const known = (await readJson<string[]>(crashedKey)) ?? [];
    const inFlight = await readJson<{ modelPath: string; launch: string }>(inFlightKey);
    if (!inFlight || inFlight.launch === LAUNCH) return known;
    const next = known.includes(inFlight.modelPath) ? known : [...known, inFlight.modelPath];
    // The marker goes only once the list holds the model: if saving fails, the next call still sees
    // the marker, so the loader never retries the load that killed the app.
    const saved = await AsyncStorage.setItem(crashedKey, JSON.stringify(next)).then(() => true, () => false);
    if (saved) await AsyncStorage.removeItem(inFlightKey).catch(ignore);
    return next;
  };
  return {
    crashed,
    started: modelPath =>
      AsyncStorage.setItem(inFlightKey, JSON.stringify({ modelPath, launch: LAUNCH })).catch(ignore),
    ended: () => AsyncStorage.removeItem(inFlightKey).catch(ignore),
    died: async modelPath => {
      const known = await crashed();
      if (!known.includes(modelPath)) await AsyncStorage.setItem(crashedKey, JSON.stringify([...known, modelPath])).catch(ignore);
    },
    forget: async () => {
      if ((await crashed()).length === 0) return false;
      await AsyncStorage.removeItem(crashedKey).catch(ignore);
      return true;
    },
  };
}
