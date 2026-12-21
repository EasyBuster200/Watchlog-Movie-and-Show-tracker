// The `watchlog` Worker (wrangler.jsonc). Cloudflare serves the app's own files from public/
// first; this script only runs for requests that match no file:
// - /v1/...  the server API (api.js)
// - /.well-known/assetlinks.json: lets the Android app open the site's sign-in links (appLinks.js)
// - anything else: handed back to the static files, which answer 404
// On a schedule (wrangler.jsonc's triggers; Cron Triggers never run in previews):
// - every hour: notifications (notifications.js), and Stremio plays that went quiet without a
//   stop (routes/stremio.js);
// - Sundays 03:00 UTC (backup.js's BACKUP_CRON; the main module may only export handlers): deletes expired rows (cleanup.js), then copies the
//   database to R2 (backup.js).

import { handleApi, isApiPath } from './api.js';
import { runBackup, BACKUP_CRON } from './backup.js';
import { runCleanup } from './cleanup.js';
import { runNotifications } from './notifications.js';
import { runStremioJobs } from './routes/stremio.js';
import { recordError } from './errors.js';
import { assetLinksResponse, ASSET_LINKS_PATH } from './appLinks.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (isApiPath(url.pathname)) return handleApi(request, env, ctx);
    if (url.pathname === ASSET_LINKS_PATH) return assetLinksResponse();
    // A friend's share link, /u/<username> (routes/friends.js), opens the Friends page on them.
    const shareLink = /^\/u\/([A-Za-z0-9_.]{3,20})\/?$/.exec(url.pathname);
    if (shareLink) return Response.redirect(`${url.origin}/friends?add=${encodeURIComponent(shareLink[1].toLowerCase())}`, 302);
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    const now = new Date(controller.scheduledTime);
    if (controller.cron !== BACKUP_CRON) {
      ctx.waitUntil(runNotifications(env, { now })
        .then(result => console.log('Notifications', JSON.stringify(result)))
        .catch(error => {
          console.error('Notifications failed', error && error.stack ? error.stack : error);
          return recordError(env, 'notifications', error);
        }));
      ctx.waitUntil(runStremioJobs(env, { now })
        .then(result => console.log('Stremio plays', JSON.stringify(result)))
        .catch(error => {
          console.error('Stremio plays failed', error && error.stack ? error.stack : error);
          return recordError(env, 'stremio', error);
        }));
      return;
    }
    ctx.waitUntil((async () => {
      // A failed cleanup mustn't stop the backup.
      try {
        console.log('Cleanup done', JSON.stringify(await runCleanup(env, now)));
      } catch (error) {
        console.error('Cleanup failed', error && error.stack ? error.stack : error);
        await recordError(env, 'cleanup', error);
      }
      try {
        console.log('Database backup saved', JSON.stringify(await runBackup(env, { now })));
      } catch (error) {
        console.error('Database backup failed', error && error.stack ? error.stack : error);
        await recordError(env, 'backup', error);
      }
    })());
  },
};
