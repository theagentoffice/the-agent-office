import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Downloads the embedding model Office Memory uses into packages/server/models,
// where src/memory/embedder.ts looks first, so the app ships it and never needs
// huggingface.co at run time. Files already there are kept. Takes the models
// folder as an argument, packages/server/models when there is none.
const server = join(dirname(fileURLToPath(import.meta.url)), '..');
const models = process.argv[2] ?? join(server, 'models');

const MODEL = 'Xenova/all-MiniLM-L6-v2';
const REVISION = process.env.MODEL_REVISION ?? 'main';
// What Transformers.js reads for a q8 feature-extraction pipeline.
const FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];

for (const file of FILES) {
  const dest = join(models, MODEL, file);
  if (existsSync(dest)) continue;
  const url = `https://huggingface.co/${MODEL}/resolve/${REVISION}/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download ${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(dest), { recursive: true });
  // A download cut short must not look like a finished file next time.
  writeFileSync(`${dest}.part`, bytes);
  renameSync(`${dest}.part`, dest);
  console.log(`${file}  ${bytes.length} bytes  sha256 ${createHash('sha256').update(bytes).digest('hex')}`);
}

console.log(`Embedding model ready in ${join(models, MODEL)}`);
