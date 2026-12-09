import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const port = Number.parseInt(process.env.PORT || '3000', 10);
const hostname = process.env.HOSTNAME || '0.0.0.0';
const internalPort = Number.parseInt(process.env.INTERNAL_PORT || String(port + 1), 10);
const certPath = path.resolve(process.cwd(), 'certificates/lan.pem');
const keyPath = path.resolve(process.cwd(), 'certificates/lan-key.pem');
const nextBin = require.resolve('next/dist/bin/next');

const hasHttpsCertificates = fs.existsSync(certPath) && fs.existsSync(keyPath);

if (!hasHttpsCertificates) {
  console.warn(
    '[start-lan] ./certificates/lan.pem or ./certificates/lan-key.pem was not found; starting HTTP-only Next.js server.',
  );
  const child = spawn(
    process.execPath,
    [nextBin, 'start', '--hostname', hostname, '--port', String(port)],
    { stdio: 'inherit' },
  );
  child.on('exit', (code) => process.exit(code ?? 0));
  process.on('SIGINT', () => child.kill('SIGINT'));
  process.on('SIGTERM', () => child.kill('SIGTERM'));
} else {
  const nextChild = spawn(
    process.execPath,
    [nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(internalPort)],
    { stdio: 'inherit' },
  );

  const httpsServer = https.createServer(
    {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    },
    (req, res) => {
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: internalPort,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            'x-forwarded-proto': 'https',
            ...(req.headers.host ? { 'x-forwarded-host': req.headers.host } : {}),
            ...(req.socket.remoteAddress ? { 'x-forwarded-for': req.socket.remoteAddress } : {}),
          },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );

      proxyReq.on('error', (error) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        res.end(`Upstream Next.js server unavailable: ${error.message}`);
      });

      req.pipe(proxyReq);
    },
  );

  httpsServer.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(internalPort, '127.0.0.1', () => {
      const headers = Object.entries(req.headers)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
        .join('\r\n');
      upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${headers}\r\n\r\n`);
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  httpsServer.on('error', (error) => {
    console.error('[start-lan] HTTPS proxy server error:', error);
    nextChild.kill();
    process.exit(1);
  });

  httpsServer.listen(port, hostname, () => {
    console.log(
      `[start-lan] Production HTTPS server listening on https://${hostname}:${port} -> Next.js http://127.0.0.1:${internalPort}`,
    );
  });

  const shutdown = (signal) => {
    httpsServer.close(() => {
      nextChild.kill(signal);
      process.exit(0);
    });
  };

  nextChild.on('exit', (code) => {
    httpsServer.close();
    process.exit(code ?? 0);
  });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
