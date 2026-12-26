import { describe, expect, test } from 'vitest';
import { slugify } from '../src/core/slug.js';

describe('slugify', () => {
  test('creates filesystem-safe lowercase slugs', () => {
    expect(slugify('Add Settings Page!')).toBe('add-settings-page');
    expect(slugify('  API: OAuth callback  ')).toBe('api-oauth-callback');
  });

  test('bounds long slugs and trims trailing hyphens', () => {
    const longSlug = slugify('a'.repeat(300));
    expect(longSlug).toHaveLength(80);
    expect(longSlug).toBe('a'.repeat(80));

    const hyphenBoundary = slugify(`${'a'.repeat(79)} bbb`);
    expect(hyphenBoundary).toBe('a'.repeat(79));
    expect(hyphenBoundary.endsWith('-')).toBe(false);

    expect(slugify('!!!')).toBe('task');
  });
});
