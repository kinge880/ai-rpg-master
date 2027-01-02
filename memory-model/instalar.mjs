// Baixa o modelo de busca por sentido (multilingual-e5-base, licença MIT) para memory-model/modelo.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const REVISION = '1ec9243030a27d1a115d5c340572074c125b58b2';
const FILES = {
  'config.json': '4c27930e59106027abab56f7531c1fa6b14bbf31e8229ec36d68affa4e869bcd',
  'tokenizer.json': '62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626',
  'tokenizer_config.json': 'efb5c0d09722e5fe59a462cd2a9976ee216d55b037597d997cd3fe833216da15',
  'onnx/model_quantized.onnx': 'df7a9a29309e3ad491e1783adf8baee710262cc06079c7cbab63c630277fac94',
};
const dir = path.join(import.meta.dirname, 'modelo');

async function sum(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

try {
  for (const [name, expected] of Object.entries(FILES)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && (await sum(file)) === expected) continue;
    console.log(`Baixando ${name}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const res = await fetch(`https://huggingface.co/Xenova/multilingual-e5-base/resolve/${REVISION}/${name}`);
    if (!res.ok || !res.body) throw new Error(`o site respondeu ${res.status} para ${name}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${file}.parcial`));
    if ((await sum(`${file}.parcial`)) !== expected) throw new Error(`${name} chegou incompleto ou diferente do esperado`);
    fs.renameSync(`${file}.parcial`, file);
  }
  fs.writeFileSync(path.join(dir, 'pronto.txt'), REVISION);
  console.log('\nPronto! Abra INICIAR_SERVIDOR.bat: o Mestre passa a lembrar também do que foi dito com outras palavras.');
} catch (err) {
  console.error(`\nERRO: ${err instanceof Error ? [err.message, err.cause?.message].filter(Boolean).join(": ") : err}\nAbra este instalador de novo. O jogo continua funcionando sem ele.`);
  process.exit(1);
}
