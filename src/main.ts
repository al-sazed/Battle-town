import '@fontsource-variable/fraunces/full.css';
import '@fontsource-variable/fraunces/full-italic.css';
import '@fontsource/dm-mono/400.css';
import '@fontsource/dm-mono/500.css';
import './styles.css';
import { BowlingApp } from './BowlingApp';
import { preloadHands } from './render/PlayerHands';

/**
 * The alley sign and posters are painted last, that is, once the variable
 * fonts are ready. Give them a short head start with a hard timeout so a slow
 * font network never holds the evening up.
 */
async function warmFonts(): Promise<void> {
  if (!('fonts' in document)) return;
  const jobs = [
    document.fonts.load('600 136px "Fraunces Variable"'),
    document.fonts.load('italic 500 136px "Fraunces Variable"'),
    document.fonts.load('400 24px "DM Mono"'),
    document.fonts.load('500 24px "DM Mono"'),
  ].map((job) => job.catch(() => [] as FontFace[]));

  const ready = Promise.all(jobs)
    .then(() => document.fonts.ready)
    .catch(() => undefined);
  const timeout = new Promise<void>((resolve) => {
    window.setTimeout(resolve, 2600);
  });
  await Promise.race([ready, timeout]);
}

async function boot(): Promise<void> {
  const status = document.getElementById('boot-status');
  try {
    await Promise.all([warmFonts(), preloadHands()]);
    if (status) status.textContent = 'Racking the pins…';
    // Let the browser paint the boot card before the scene builds.
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    const app = new BowlingApp();
    app.start();
    if (import.meta.env.DEV) {
      // Developer handle for debugging and automated play-testing. Stripped
      // from production builds by Vite's constant folding.
      (window as unknown as Record<string, unknown>).__hearthLanes = app;
    }
  } catch (err) {
    console.error('Hearth Lanes scene init failed:', err);
    const message = err instanceof Error ? err.message : String(err);
    BowlingApp.showFatal(
      `The alley could not be built (${message}). Try a current browser with WebGL and hardware acceleration enabled.`,
    );
  }
}

void boot();
