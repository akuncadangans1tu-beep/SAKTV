import { jsonResponse } from '../../src/pages-functions-shared.js';

export function onRequestPost() {
  return jsonResponse({
    error: 'Refresh manual tidak tersedia pada deployment Cloudflare ini. Gunakan workflow GitHub Actions untuk pembaruan katalog.',
  }, 405, { Allow: 'POST' });
}
