import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'Offset — Intelligent Distraction Interrupter',
    short_name: 'Offset',
    description:
      'Restore intentional control over browsing behaviour without hard blocking the internet.',
    permissions: [
      'tabs',
      'storage',
      'alarms',
      'idle',
      'webNavigation',
      'notifications',
      'scripting',
    ],
    host_permissions: ['http://*/*', 'https://*/*'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Offset — Intentional Browsing',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
  },
});
