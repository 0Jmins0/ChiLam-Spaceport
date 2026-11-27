export const EDITOR_OVERRIDE_FIELDS = [
  'title',
  'summary',
  'content',
  'sourceName',
  'originalUrl',
  'publishedAt',
  'category',
  'tags',
  'relatedContent',
  'targetType',
  'priority',
  'includeInTimeline',
] as const;

export type EditorOverrideField = (typeof EDITOR_OVERRIDE_FIELDS)[number];

export type EditorPatch = Partial<Record<EditorOverrideField, unknown>>;

export function addManualOverrides(
  current: readonly string[],
  patch: EditorPatch,
): EditorOverrideField[] {
  const allowed = new Set<string>(EDITOR_OVERRIDE_FIELDS);
  const next = new Set(
    current.filter((field): field is EditorOverrideField => allowed.has(field)),
  );

  for (const field of Object.keys(patch)) {
    if (allowed.has(field)) next.add(field as EditorOverrideField);
  }

  return EDITOR_OVERRIDE_FIELDS.filter((field) => next.has(field));
}

export function resolveDraftValue<T>(editorValue: T | null | undefined, aiValue: T): T {
  return editorValue ?? aiValue;
}

export function mergeAiSuggestion<T extends Record<string, unknown>>(
  currentAi: T,
  nextAi: Partial<T>,
  manualOverrides: readonly string[],
): T {
  const protectedFields = new Set(manualOverrides);
  const result = { ...currentAi };

  for (const [field, value] of Object.entries(nextAi)) {
    if (!protectedFields.has(field) && value !== undefined) {
      result[field as keyof T] = value as T[keyof T];
    }
  }

  return result;
}
