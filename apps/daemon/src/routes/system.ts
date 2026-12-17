import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';

import {
  AppSettingsUpdateSchema,
  AutoStartSetInputSchema,
  DatabaseBackupInputSchema,
  RespondPairingInputSchema,
  ToolsetSettingSchema,
  WindowSettingsUpdateSchema,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import { APP_NAME } from '../config.ts';
import { DesktopDatabaseService } from '@openscout/core';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';

export const systemRoutes = new Hono();

systemRoutes.get('/app/info', () => {
  const { appVersion, appPaths } = getDaemonContext();
  return Response.json({
    name: APP_NAME,
    version: appVersion,
    isPackaged: false,
    platform: (['darwin', 'win32', 'linux'].includes(process.platform)
      ? process.platform
      : 'linux') as 'darwin' | 'win32' | 'linux',
    userDataPath: appPaths.userData,
  });
});

systemRoutes.get('/settings', () => {
  throw new AppError('NOT_IMPLEMENTED', 'Settings storage is not available yet');
});
systemRoutes.patch('/settings', zValidator('json', AppSettingsUpdateSchema, validationHook), () => {
  throw new AppError('NOT_IMPLEMENTED', 'Settings storage is not available yet');
});
systemRoutes.get('/settings/toolset', async (c) =>
  c.json(await getDaemonContext().toolsetSettings.get()),
);
systemRoutes.put(
  '/settings/toolset',
  zValidator('json', ToolsetSettingSchema, validationHook),
  async (c) => c.json(await getDaemonContext().toolsetSettings.update(c.req.valid('json'))),
);
systemRoutes.get('/settings/window', async (c) => {
  const { closeToTray } = await getDaemonContext().windowSettingsStore.get();
  return c.json({ closeToTray });
});
systemRoutes.patch(
  '/settings/window',
  zValidator('json', WindowSettingsUpdateSchema, validationHook),
  async (c) => {
    const next = await getDaemonContext().windowSettingsStore.update(c.req.valid('json'));
    return c.json({ closeToTray: next.closeToTray });
  },
);

systemRoutes.get('/autostart', async (c) => c.json(await getDaemonContext().autostart.get()));
systemRoutes.put(
  '/autostart',
  zValidator('json', AutoStartSetInputSchema, validationHook),
  async (c) => c.json(await getDaemonContext().autostart.set(c.req.valid('json').enabled)),
);

systemRoutes.get('/update/status', (c) => c.json(getDaemonContext().updateController.getStatus()));
systemRoutes.post('/update/check', async (c) =>
  c.json(await getDaemonContext().updateController.check()),
);
systemRoutes.post('/update/install', async (c) =>
  c.json(await getDaemonContext().updateController.install()),
);
systemRoutes.post('/update/open-release-page', async (c) =>
  c.json(await getDaemonContext().updateController.openReleasePage()),
);

systemRoutes.get('/extension/status', async (c) =>
  c.json(await getDaemonContext().channel.getStatus()),
);
systemRoutes.delete('/extension/pairing', async (c) =>
  c.json(await getDaemonContext().channel.revokePairing()),
);
systemRoutes.post(
  '/extension/pairing/respond',
  zValidator('json', RespondPairingInputSchema, validationHook),
  async (c) => c.json(await getDaemonContext().channel.respondToPairing(c.req.valid('json'))),
);
systemRoutes.post('/extension/store-page', async (c) =>
  c.json(await getDaemonContext().channel.openStorePage()),
);

systemRoutes.get('/database', async (c) => {
  const context = getDaemonContext();
  const service = new DesktopDatabaseService({
    handle: context.container.core.database,
    databasePath: context.container.databasePath,
    backupsDir: `${context.appPaths.database}/backups`,
  });
  return c.json(await service.getInfo());
});
systemRoutes.post(
  '/database/backups',
  zValidator('json', DatabaseBackupInputSchema, validationHook),
  async (c) => {
    const context = getDaemonContext();
    const service = new DesktopDatabaseService({
      handle: context.container.core.database,
      databasePath: context.container.databasePath,
      backupsDir: `${context.appPaths.database}/backups`,
    });
    return c.json(await service.backup(c.req.valid('json')));
  },
);
