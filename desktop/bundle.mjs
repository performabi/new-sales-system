import { build } from 'esbuild';
const common = { bundle: true, platform: 'node', target: 'node24', format: 'cjs', external: ['electron', 'serialport'], legalComments: 'none' };
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'build/main.cjs' });
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'build/preload.cjs' });
