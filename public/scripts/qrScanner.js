// A camera QR scanner in a full-screen dialog: Settings → Scan a sign-in QR code (decided with
// the user, like Discord; see serverApi.js's QR sign-in). `openQrScanner({ title, hint, accept })`
// resolves the first code read that `accept(text)` likes, or null when closed. The browser's own
// BarcodeDetector reads it where there is one (Chrome, Android); elsewhere (iPhone) the vendored
// jsQR (scripts/vendor/jsQR.js, Apache 2.0) reads frames drawn to a canvas. Without a camera, or
// with permission refused, it says so and points to signing in with email instead (decided with
// the user: no typed fallback). In the Android app the camera permission comes from the manifest,
// and Capacitor asks for it the first time.

const QR_SCAN_EVERY_MS = 200;

function cameraUnavailableText(error) {
  const name = error && error.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return "Watchlog isn't allowed to use the camera. Allow it in your phone's settings, or sign in with your email on the other device instead.";
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || !navigator.mediaDevices) {
    return "This device has no camera Watchlog can use. Sign in with your email on the other device instead.";
  }
  return "The camera couldn't start. Try again, or sign in with your email on the other device instead.";
}

async function makeQrReader() {
  if ('BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (formats.includes('qr_code')) {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        return async video => {
          const codes = await detector.detect(video);
          return codes.length ? codes[0].rawValue : null;
        };
      }
    } catch (error) { /* fall back to jsQR */ }
  }
  if (typeof jsQR !== 'function') return null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return async video => {
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return null;
    // Smaller frames read faster and QR codes on a screen are big.
    const scale = Math.min(1, 640 / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' });
    return found ? found.data : null;
  };
}

function openQrScanner({ title = 'Scan a QR code', hint = '', accept = () => true } = {}) {
  return new Promise(resolve => {
    const overlay = el('div', 'qr-scanner');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    const head = el('div', 'qr-scanner__head');
    head.appendChild(el('h2', 'qr-scanner__title', title));
    const close = el('button', 'qr-scanner__close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close the scanner');
    close.innerHTML = ttIcon('close', { size: 22 });
    head.appendChild(close);
    const view = el('div', 'qr-scanner__view');
    const video = document.createElement('video');
    video.setAttribute('playsinline', '');
    video.muted = true;
    view.appendChild(video);
    view.appendChild(el('div', 'qr-scanner__frame'));
    const message = el('p', 'qr-scanner__hint', hint);
    message.setAttribute('role', 'status');
    overlay.append(head, view, message);
    document.body.appendChild(overlay);

    let stream = null;
    let timer = null;
    let done = false;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (stream) stream.getTracks().forEach(track => track.stop());
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = event => { if (event.key === 'Escape') finish(null); };
    document.addEventListener('keydown', onKey);
    close.addEventListener('click', () => finish(null));

    const fail = error => {
      view.hidden = true;
      message.textContent = cameraUnavailableText(error);
      message.classList.add('qr-scanner__hint--error');
    };

    (async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fail(null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch (error) {
        return fail(error);
      }
      if (done) { stream.getTracks().forEach(track => track.stop()); return undefined; }
      video.srcObject = stream;
      await video.play().catch(() => {});
      const read = await makeQrReader();
      if (!read) return fail(null);
      const scan = async () => {
        if (done) return;
        let text = null;
        try { text = await read(video); } catch (error) { text = null; }
        if (text && accept(text)) { finish(text); return; }
        if (text) message.textContent = "That isn't a Watchlog sign-in code. Point the camera at the QR on the sign-in screen.";
        timer = setTimeout(scan, QR_SCAN_EVERY_MS);
      };
      scan();
      return undefined;
    })();
  });
}
