// Circuits saved under a name in the browser (localStorage). The list is plain data,
// newest first: [{ name, fragment, at }], where `fragment` is what a permalink carries
// after its '#', so a saved circuit keeps everything a link keeps. ui.js does the
// storing; these functions only read and change the list.

export const MAX_SAVED_NAME = 60;

// The list stored as JSON text; anything unreadable counts as an empty list.
export function readSaved(text) {
  let list;
  try { list = JSON.parse(text || '[]'); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((e) => e && typeof e.name === 'string' && e.name && typeof e.fragment === 'string');
}

// An error message for a name that cannot be used, or null.
export function savedNameError(name) {
  if (!name.trim()) return 'give the circuit a name';
  if (name.trim().length > MAX_SAVED_NAME) return `a name has at most ${MAX_SAVED_NAME} characters`;
  return null;
}

// The list with `name` saved (replacing a circuit of the same name) and put first.
export function putSaved(list, name, fragment, at = new Date().toISOString()) {
  name = name.trim();
  return [{ name, fragment, at }, ...list.filter((e) => e.name !== name)];
}

export function dropSaved(list, name) {
  return list.filter((e) => e.name !== name);
}
