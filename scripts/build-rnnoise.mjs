import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Pin both source and weights; the shipped executable never downloads a model.
const revision = '70f1d256acd4b34a572f999a05c87bf00b67730d';
const sourceHash = 'f61ee0b3f4c4cd337303e003d333357c5eaf25ef5d75a742109ee59e9a0a3932';
const modelHash = '0a8755f8e2d834eff6a54714ecc7d75f9932e845df35f8b59bc52a7cfe6e8b37';
const directory = resolve('.tools/rnnoise', revision);

async function archive(name, url, hash) {
  const path = `${directory}/${name}.tar.gz`;
  let data;
  try {
    data = await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`RNNoise download failed: ${response.status}`);
    data = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(data).digest('hex') !== hash)
    throw new Error(`RNNoise ${name} checksum mismatch`);
  await writeFile(path, data);
  return path;
}

export async function buildRnnoise(target) {
  await mkdir(directory, { recursive: true });
  const source = await archive(
    'source',
    `https://codeload.github.com/xiph/rnnoise/tar.gz/${revision}`,
    sourceHash,
  );
  const model = await archive(
    'model',
    `https://media.xiph.org/rnnoise/models/rnnoise_data-${modelHash}.tar.gz`,
    modelHash,
  );
  const root = `${directory}/source`;
  await mkdir(root, { recursive: true });
  execFileSync('tar', ['-xzf', source, '--strip-components=1', '-C', root]);
  execFileSync('tar', ['-xzf', model, '-C', root, 'src/rnnoise_data.c', 'src/rnnoise_data.h']);
  const objects = [];
  const output = `${directory}/${target}`;
  await mkdir(output, { recursive: true });
  for (const name of [
    'denoise',
    'rnn',
    'pitch',
    'kiss_fft',
    'celt_lpc',
    'nnet',
    'nnet_default',
    'parse_lpcnet_weights',
    'rnnoise_data',
    'rnnoise_tables',
  ]) {
    const object = `${output}/${name}.o`;
    execFileSync(
      'clang',
      [
        '-target',
        target,
        '-O3',
        '-DRNNOISE_BUILD',
        '-I',
        `${root}/include`,
        '-I',
        `${root}/src`,
        '-c',
        `${root}/src/${name}.c`,
        '-o',
        object,
      ],
      { stdio: 'inherit' },
    );
    objects.push(object);
  }
  const library = `${output}/librnnoise.a`;
  execFileSync('libtool', ['-static', '-o', library, ...objects]);
  await writeFile(
    `${root}/include/module.modulemap`,
    'module RNNoise { header "rnnoise.h" export * }\n',
  );
  return {
    flags: ['-I', `${root}/include`, '-L', output, '-lrnnoise'],
    license: `${root}/COPYING`,
  };
}
