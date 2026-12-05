import { cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// tsc only emits JavaScript, and the built-in skills are read from disk next to it.
// Takes the output folder as an argument, `dist` when there is none.
const server = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.argv[2] ? resolve(process.argv[2]) : join(server, 'dist');
cpSync(join(server, 'src', 'skills', 'builtin'), join(dist, 'skills', 'builtin'), {
  recursive: true,
  filter: (src) => !src.endsWith('.ts'),
});
