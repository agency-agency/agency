// This fixture is forked only by the lock test. No live process is selected.
import fs from 'node:fs';
import path from 'node:path';
import { FsByteStore } from '../../src/bytestore.ts';

const [mode, root, etag] = process.argv.slice(2);
if (mode === 'hold-foreign-proc') {
  // Model an ancestor's /proc mount: self identifies us with its ancestor PID, while our local
  // numeric PID addresses an unrelated process. No namespaces or external processes are altered.
  const readFile = fs.promises.readFile.bind(fs.promises);
  fs.promises.readFile = async (file, ...args) => {
    const result = await readFile(file, ...args);
    if (String(file) === '/proc/self/stat') return result.replace(/^\d+/, String(process.pid + 1_000_000));
    if (String(file) === `/proc/${process.pid}/stat`) {
      const end = result.lastIndexOf(')') + 2;
      const fields = result.slice(end).trim().split(/\s+/);
      fields[19] = '0';
      return result.slice(0, end) + fields.join(' ');
    }
    return result;
  };
}
if (mode.startsWith('hold')) {
  const rename = fs.promises.rename.bind(fs.promises);
  fs.promises.rename = async (from, to) => {
    await rename(from, to);
    if (String(to) === path.join(root, 'objects/head.lock')) {
      process.send({ held: true });
      await new Promise((resolve) => setTimeout(resolve, 60_000));
    }
  };
}
const result = await new FsByteStore(root).put('head', new TextEncoder().encode(String(process.pid)), { ifMatch: etag });
process.send(result);
process.disconnect();
