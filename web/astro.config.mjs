// @ts-check
import { defineConfig } from 'astro/config';

// Static marketing site: `npm run build` writes plain files to dist/.
export default defineConfig({
  output: 'static',
});
