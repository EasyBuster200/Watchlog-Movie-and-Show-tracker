// Android App Links (decided with the user): the sign-in QR is a link,
// https://<site>/approve#l=<id>&c=<code> (routes/qrLogin.js), and a phone's camera app opens it in
// the Watchlog app instead of the browser, because this file says the app may handle the site's
// links (AndroidManifest.xml's autoVerify intent filter; Android checks it when the app is
// installed or updated). Served by index.js at /.well-known/assetlinks.json.
//
// The fingerprint is the release signing certificate's SHA-256 (not a secret: every APK carries
// it). Debug builds are signed with another key, so they aren't trusted and links open the browser.

// The app id since 3.0 (decided with the user; 2.x was com.tvtimeclone.app, which no longer
// opens these links). Must match android/app/build.gradle's applicationId.
export const ANDROID_PACKAGE = 'com.watchlogtracker.app';
export const ANDROID_CERT_SHA256 = '1A:EF:A4:3B:CD:F2:0E:DE:01:A0:EF:89:3C:82:1F:90:32:02:8C:AC:C7:AD:A0:63:E5:F4:8E:7B:E8:21:4F:CE';
export const ASSET_LINKS_PATH = '/.well-known/assetlinks.json';

export function assetLinksResponse() {
  const body = [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: [ANDROID_CERT_SHA256] },
  }];
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' },
  });
}
