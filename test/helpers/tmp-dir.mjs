import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createRealTempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
