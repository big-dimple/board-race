import { defineConfig } from 'vite';

// Cloudflare Pages injects this SHA for Git-integrated builds. Keep an
// explicitly supplied VITE_GIT_SHA (e.g. GitHub Actions) authoritative;
// otherwise replace only the local "dev" fallback so the deployed HTML can
// identify the exact source commit.
const pagesCommit = process.env.CF_PAGES_COMMIT_SHA;
if (pagesCommit && /^[0-9a-f]{40}$/i.test(pagesCommit) &&
    (!process.env.VITE_GIT_SHA || process.env.VITE_GIT_SHA === 'dev')) {
  process.env.VITE_GIT_SHA = pagesCommit;
}

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    // Do not silently leave a second Vite process on 5174 when a previous
    // session still owns the canonical development port.
    strictPort: true,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});
