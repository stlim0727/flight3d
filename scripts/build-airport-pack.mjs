import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const packs = new Map([
  ['RKPC', ['rkpc/tower.py', 'rkpc/buildings.py']],
  ['RKSI', ['rksi/architecture.py']],
  ['VNLK', ['vnlk/buildings.py']],
]);
const scripts = packs.get(process.argv[2]);
if (!scripts) throw Error('Usage: npm run build:airport -- RKPC|RKSI|VNLK');
const root = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Blender Foundation');
const installed = process.platform === 'win32' && existsSync(root)
  ? readdirSync(root).sort().reverse().map(dir => join(root, dir, 'blender.exe')).find(existsSync)
  : null;
const result = spawnSync(process.env.BLENDER_BIN || installed || 'blender', [
  '--background', '--factory-startup', '--python-exit-code', '1',
  ...scripts.flatMap(script => ['--python', 'assets/blender/' + script]),
], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
