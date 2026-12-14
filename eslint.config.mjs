// Lint for every package: `npm run lint` here, or in a package for just that one.
// Correctness rules only; nothing here is about formatting.

import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      'packages/desktop/app/',
      'packages/desktop/release/',
      'packages/server/models/',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore marks a name kept on purpose, such as an argument an interface requires.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // `catch {}` is how the code says a failure doesn't matter.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Style only: `any` is used on purpose for loose JSON in tests and fakes.
      '@typescript-eslint/no-explicit-any': 'off',
      // Style only: errors are rewritten into words for people, with the original's message in the text.
      'preserve-caught-error': 'off',
      // Style only: `let` before a closure that reads the variable is used on purpose.
      'prefer-const': 'off',
      // Style only: tests match text laid out with runs of spaces.
      'no-regex-spaces': 'off',
      // The code strips terminal colours and control characters on purpose.
      'no-control-regex': 'off',
    },
  },
  {
    // The files each package's tsconfig covers, so the type-aware rules can read their types.
    files: ['packages/*/src/**/*.ts', 'packages/ui/vite.config.ts', 'packages/extension/e2e/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // A promise nobody awaits loses its error. Mark a deliberate background task with `void`.
      // node:test's describe/it/test return promises the runner itself waits on.
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['describe', 'it', 'test'] }] },
      ],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    rules: {
      // Plain JS here runs in Node, Electron preloads or a page; telling their globals apart needs another package.
      'no-undef': 'off',
    },
  },
  {
    // Electron preloads must be CommonJS.
    files: ['**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
