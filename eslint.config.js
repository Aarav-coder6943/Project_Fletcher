import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', '.netlify/**', '**/*.d.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the typed API client in src/lib/api.ts instead.' },
      ],
    },
  },
  {
    files: ['tests/**/*.ts', 'tests/**/*.tsx', '*.config.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-console': 'off',
    },
  },
  {
    // The API client and the examiner are the only places allowed to reach
    // for `fetch` — everything else goes through them.
    files: ['src/lib/api.ts', 'src/lib/examiner.ts'],
    rules: {
      'no-restricted-globals': 'off',
    },
  },
);
