// Builds the Windows installer. Works on Windows, and on Linux without Wine.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

if (process.platform === 'linux') {
  // electron-builder normally runs the half-built installer in Wine just to get its
  // uninstaller out. It can also read it straight from the file, but only does so on
  // recent Macs. This switches that on for Linux.
  require('app-builder-lib/out/util/macosVersion').isMacOsCatalina = () => true;
}
const { build, Platform, Arch } = require('electron-builder');
const files = await build({ targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never' });
for (const f of files.filter((x) => x.endsWith('.exe'))) {
  console.log('\nInstaller:', f);
  // Paste this into Admin, Tills and Devices, Till Updates
  console.log('Checksum: ', createHash('sha512').update(readFileSync(f)).digest('hex'));
}
