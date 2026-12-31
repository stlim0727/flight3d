import sonarjs from 'eslint-plugin-sonarjs';

const STRICT_MODULAR_FILES = [
  'src/core/CommandBus.js',
  'src/core/RenderPose.js',
  'src/core/helicopterDynamicsAdapter.js',
  'src/cameras/cinematicShotHandlers.js',
];

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'public/**',
      'assets/**',
    ],
  },
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: {
      sonarjs,
    },
    rules: {
      complexity: ['warn', 25],
      'max-depth': ['warn', 5],
      'sonarjs/cognitive-complexity': ['warn', 30],
      'sonarjs/no-duplicated-branches': 'warn',
      'sonarjs/no-identical-functions': 'warn',
    },
  },
  {
    files: STRICT_MODULAR_FILES,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: {
      sonarjs,
    },
    rules: {
      complexity: ['error', 15],
      'max-depth': ['error', 4],
      'max-params': ['error', 5],
      'max-lines-per-function': ['error', { max: 95, skipBlankLines: true, skipComments: true }],
      'sonarjs/cognitive-complexity': ['error', 18],
      'sonarjs/no-duplicated-branches': 'error',
      'sonarjs/no-identical-functions': 'error',
    },
  },
];
