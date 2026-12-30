import { test as base, expect } from '@playwright/test';

const analyticsHost =
  /(^|\.)(google-analytics\.com|googletagmanager\.com|analytics\.google\.com)$/i;

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route('**/*', async (route) => {
      const host = new URL(route.request().url()).hostname;
      if (analyticsHost.test(host)) {
        await route.abort();
        return;
      }
      await route.continue();
    });
    await use(context);
  },
});

export { expect };
