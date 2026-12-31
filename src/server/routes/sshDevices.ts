import { Router, type RequestHandler } from 'express';
import { sshHost } from '../appSettings.js';
import { listSshAliases } from '../sshAliases.js';
import { listSshDevices, SshError, updateSshDevice, type SshAction } from '../sshSync.js';

const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

export function sshDeviceRoutes(): Router {
  const router = Router();
  router.use((req, res, next) => {
    // These operations use the local user's SSH identity. Require a local
    // peer and Host as well as a same-origin JSON request from browsers.
    const host = req.get('host') ?? '';
    const origin = req.get('origin');
    const peer = req.socket.remoteAddress;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer ?? '') || !loopback.test(host)
      || (origin && origin !== 'http://' + host) || req.get('sec-fetch-site') === 'cross-site') {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', (_req, res) => { res.json({ devices: listSshDevices() }); });
  router.get('/aliases', async (_req, res) => { res.json({ aliases: await listSshAliases() }); });
  const mutate = (action: SshAction): RequestHandler => async (req, res) => {
    const host = sshHost.safeParse(req.body?.host);
    if (!req.is('application/json') || !host.success) {
      res.status(400).json({ error: 'invalid_host' });
      return;
    }
    try {
      await updateSshDevice(action, host.data, req.body.enabled);
      res.json({ devices: listSshDevices() });
    } catch (error) {
      const failure = error instanceof SshError ? error : new SshError('storage', 500);
      res.status(failure.status).json({ error: failure.message });
    }
  };
  router.post('/', mutate('add'));
  router.post('/sync', mutate('sync'));
  router.put('/', mutate('toggle'));
  router.delete('/', mutate('remove'));
  return router;
}
