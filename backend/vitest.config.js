import { defineConfig, configDefaults } from 'vitest/config';

export default defineConfig({
  test: {
    // .aws-sam/ holds a built copy of the code (including tests); do not run it twice.
    exclude: [...configDefaults.exclude, '.aws-sam/**'],
  },
});
