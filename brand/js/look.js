// The studio's look: each step is its own "app" with a colour (data-hue, see app.css) and a glyph.
const g = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="1.25" fill="currentColor" stroke="none"/>`;

export const STEP_ICON = {
  studio: g('<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>'),
  brief: g('<path d="M7 3.5h6.5L18 8v12.5H7z"/><path d="M13 3.5V8h5"/><path d="M9.8 12.5h5.4M9.8 16h5.4"/>'),
  identity: g('<path d="M12 3.4l5.6 6-2.4 8.4H8.8L6.4 9.4z"/><path d="M12 3.4v6.9"/><circle cx="12" cy="11.8" r="1.5"/><path d="M8.6 20.6h6.8"/>'),
  design: g(`<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.9 1.4-1.9-.5-1.2.3-2.5 1.6-2.5h1.6a3.9 3.9 0 0 0 3.9-3.9C20.5 7.4 16.7 3.5 12 3.5z"/>${dot(8, 11)}${dot(11, 7.6)}${dot(15.2, 8.4)}`),
  images: g('<rect x="3.5" y="5" width="17" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l4.8-4.6 3.4 3.1 2.8-2.6L20 17.5"/>'),
  video: g('<rect x="3.5" y="5.5" width="17" height="13" rx="3.2"/><path d="M10.3 9.3v5.4l4.5-2.7z" fill="currentColor"/>'),
  spot: g('<path d="M4 10h16v8.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 10l.9-4.2 14.6-1.6.5 4.1"/><path d="M9.2 5.3l2.2 4.4M14.5 4.7l2.2 4.6"/>'),
  campaign: g('<path d="M4 10.2v3.6c0 .6.4 1 1 1h2l5.5 4V5.2L7 9.2H5c-.6 0-1 .4-1 1z"/><path d="M16 9a4 4 0 0 1 0 6M18.6 6.5a7.5 7.5 0 0 1 0 11"/>'),
};

// A gradient app tile for a step (or the studio itself).
export function appIcon(key, size = 40) {
  return `<span class="app-icon" data-hue="${key}" style="--s:${size}px" aria-hidden="true">${STEP_ICON[key] || STEP_ICON.studio}</span>`;
}

// Appearance: dark (default, like pro creative apps), light, or follow the device.
const THEME_KEY = 'epical.brandstudio.theme';
export const THEMES = [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Match this device']];
export function getTheme() { try { return localStorage.getItem(THEME_KEY) || 'dark'; } catch (e) { return 'dark'; } }
export function setTheme(t) {
  try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode */ }
  document.documentElement.dataset.theme = t;
  const light = t === 'light' || (t === 'auto' && matchMedia('(prefers-color-scheme: light)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', light ? '#F5F5F7' : '#0B0B0F'));
}
