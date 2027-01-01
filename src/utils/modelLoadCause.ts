/**
 * Why a model would not open, as one fixed code: for the words on screen and for the numbers. OGAI-E reads what the
 * engine said and gives the code; nothing here reads an engine's words.
 */

/** OGAI-E's codes that the app and its numbers have always called something else. */
const OUR_NAME: Readonly<Record<string, string>> = { model_corrupt: 'model_file_damaged' };

/** The code for a load that no chip could do. Without one from OGAI-E nobody knows why. */
export const loadCause = (engineCode: string | undefined): string =>
  engineCode ? OUR_NAME[engineCode] ?? engineCode : 'model_load_unexplained';

/** What the person is told, by cause. The engine's own words are for the report (`detail` and the log), never the screen. */
const WHY_NOT_LOADED: Readonly<Record<string, string>> = {
  out_of_memory: 'This model needs more memory than this phone has free. Close other apps, or pick a smaller model.',
  engine_outdated: 'This model is newer than this version of the app. Update the app, or pick another model.',
  model_file_damaged: "This model's file is damaged. Download it again, or pick another model.",
  model_unsupported: "This app can't run this model. Pick another one.",
  not_a_chat_model: "This file isn't a chat model. Pick another one.",
};
export const whyNotLoaded = (code: string): string =>
  WHY_NOT_LOADED[code] ?? "This model didn't open. Try again, or pick another model.";
