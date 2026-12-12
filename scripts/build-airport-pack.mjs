import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv[2] !== 'RKPC') throw Error('Usage: npm run build:airport -- RKPC');
const root = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Blender Foundation');
const installed = process.platform === 'win32' && existsSync(root)
  ? readdirSync(root).sort().reverse().map(dir => join(root, dir, 'blender.exe')).find(existsSync)
  : null;
const result = spawnSync(process.env.BLENDER_BIN || installed || 'blender', [
  '--background', '--factory-startup', '--python-exit-code', '1', '--python', 'assets/blender/rkpc/tower.py',
  '--python', 'assets/blender/rkpc/buildings.py',
], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
