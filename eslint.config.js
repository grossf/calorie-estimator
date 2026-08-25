/**
 * Linter, decided at Stage 3 (CLAUDE.md → Commands said "TBD (Stage 3)").
 *
 * Deliberately **not** type-checked linting: `npm run typecheck` already runs
 * `tsc -b` over the same code, so a second type-aware pass would double the
 * cost to re-report the same errors. This config covers what the compiler does
 * not — unused values, obvious mistakes, and a small number of house rules.
 */

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'packages/*/dist/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      // `_unused` is the escape hatch, and it has to be written on purpose.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // The kcal rules in CLAUDE.md are about named constants, not magic
      // numbers appearing anywhere — but a bare `==` really is always a bug.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['error', 'warn'] }],
    },
  },
  {
    // Demos and CLIs exist to print things.
    files: ['**/demo.ts', '**/seed.ts', '**/show-day.ts', '**/main.ts', '**/tune.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.test.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
