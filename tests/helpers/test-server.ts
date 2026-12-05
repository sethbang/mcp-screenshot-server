import { createServer, type Server } from 'node:http';

export interface TestServer {
  /** Base URL including port, e.g. http://127.0.0.1:12345 */
  url: string;
  /** Every request path the server has received, in arrival order. */
  requests: string[];
  /** Shut down the server. Call in afterAll. */
  close: () => Promise<void>;
}

/**
 * Start a local HTTP server on a random port serving test HTML pages.
 * Binds to 127.0.0.1 explicitly so tests can use it with allowLocal.
 */
export function createTestServer(): Promise<TestServer> {
  const requests: string[] = [];
  return new Promise((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      const url = req.url ?? '/';
      requests.push(url);

      if (url === '/simple.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><div id="target">Hello</div></body></html>');
      } else if (url === '/delayed-element.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>
          <script>setTimeout(() => {
            const el = document.createElement('div');
            el.id = 'delayed';
            el.textContent = 'Appeared';
            document.body.appendChild(el);
          }, 500);</script>
        </body></html>`);
      } else if (url === '/tall-page.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body><div style="height:5000px;background:linear-gradient(red,blue)">Tall</div></body></html>`);
      } else if (url === '/tall-4000.html') {
        // Exactly 1280 x 4000 CSS px at a 1280-wide viewport: aspect 3.125, well over the 1.5 inline cap.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body style="margin:0"><div style="width:1280px;height:4000px;background:linear-gradient(#fff,#36c)">
          <h1 style="margin:0;padding:24px;font:48px sans-serif">Top of the tall page</h1></div></body></html>`);
      } else if (url === '/popup.html') {
        // Opens a popup on load. Without popup blocking this both issues an
        // unvalidated request and wedges page.screenshot() indefinitely.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>Opener
          <a id="a" href="/popup-target?via=anchor" target="_blank">a</a>
          <form id="f" action="/popup-target" target="_blank"><input name="via" value="form"></form>
          <iframe srcdoc="<script>window.open('/popup-target?via=iframe')</script>"></iframe>
          <script>
            window.open('/popup-target?via=open');
            document.getElementById('a').click();
            document.getElementById('f').submit();
          </script></body></html>`);
      } else if (url.startsWith('/popup-target')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Popup</body></html>');
      } else if (url.startsWith('/slow')) {
        // Never responds: holds a navigation open until the client gives up.
        // close() drops the socket.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.write('<html><body>Loading');
      } else if (url === '/redirect-ok') {
        res.writeHead(302, { Location: '/simple.html' });
        res.end();
      } else if (url === '/redirect-evil') {
        res.writeHead(302, { Location: 'http://169.254.169.254/' });
        res.end();
      } else if (url === '/js-nav-private') {
        // Client-side navigation to a blocked address, while the page parses.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>JS nav<script>location.href = 'http://10.0.0.1/';</script></body></html>`);
      } else if (url === '/js-nav-private-late') {
        // The same, after load (inside the networkidle0 wait).
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>JS nav late<script>
          addEventListener('load', () => setTimeout(() => { location.href = 'http://10.0.0.1/'; }, 100));
        </script></body></html>`);
      } else if (url === '/redirect-private') {
        res.writeHead(302, { Location: 'http://10.0.0.1/' });
        res.end();
      } else {
        res.writeHead(404);
        res.end('Not Found');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Unexpected server address'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise<void>((res, rej) => {
          server.close(err => err ? rej(err) : res());
          // Drop held-open sockets (e.g. /slow) so close() can finish.
          server.closeAllConnections();
        }),
      });
    });
  });
}
