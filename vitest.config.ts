import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  test: {
    include: ['{pi,shared,web-app}/src/**/*.test.{ts,tsx}'],
  },
});
