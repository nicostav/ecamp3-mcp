import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'ecamp3', 'coverage'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      // stdout belongs to the MCP protocol; log to stderr only
      'no-console': ['error', { allow: ['error', 'warn'] }],
    },
  },
)
