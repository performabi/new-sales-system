import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'desktop/ui', 'desktop/build', 'desktop/release']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // Rows from the database are checked on the server, not described field by field here.
      '@typescript-eslint/no-explicit-any': 'off',
      // Pages load their data when they open. That is what these effects do.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
])
