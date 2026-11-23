import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const isWatch = process.argv.includes('--watch');

function copyStaticAssets() {
  mkdirSync(resolve(distDir, 'offscreen'), { recursive: true });
  mkdirSync(resolve(distDir, 'options'), { recursive: true });
  mkdirSync(resolve(distDir, 'ort'), { recursive: true });

  // Manifest
  cpSync(
    resolve(rootDir, 'public/manifest.json'),
    resolve(distDir, 'manifest.json'),
  );

  // Offscreen & Options HTML / CSS / AudioWorklet
  cpSync(
    resolve(rootDir, 'src/offscreen/offscreen.html'),
    resolve(distDir, 'offscreen/offscreen.html'),
  );
  cpSync(
    resolve(rootDir, 'src/offscreen/pcm-processor.js'),
    resolve(distDir, 'offscreen/pcm-processor.js'),
  );
  cpSync(
    resolve(rootDir, 'src/options/options.html'),
    resolve(distDir, 'options/options.html'),
  );
  cpSync(
    resolve(rootDir, 'src/options/options.css'),
    resolve(distDir, 'options/options.css'),
  );

  cpSync(
    resolve(rootDir, 'src/options/site-access.html'),
    resolve(distDir, 'options/site-access.html'),
  );

  // ONNX Runtime Web WASM / JSEP ローカルバンドル（リモートJS/WASM読み込みを完全排除）
  const ortSources = [
    resolve(rootDir, 'node_modules/onnxruntime-web/dist'),
    resolve(rootDir, 'node_modules/@huggingface/transformers/dist'),
  ];
  let copiedCount = 0;
  for (const dir of ortSources) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (
        file.startsWith('ort-wasm-') &&
        (file.endsWith('.wasm') || file.endsWith('.mjs'))
      ) {
        cpSync(resolve(dir, file), resolve(distDir, 'ort', file));
        copiedCount += 1;
      }
    }
  }
  console.log(`[build] Copied static assets & ${copiedCount} ORT runtime files into dist/ort/`);
}

const targets = [
  {
    name: 'background',
    entry: resolve(rootDir, 'src/background/index.ts'),
    outFile: 'background/index.js',
    format: 'es',
  },
  {
    name: 'content',
    entry: resolve(rootDir, 'src/content/index.ts'),
    outFile: 'content/index.js',
    format: 'iife',
    globalName: 'WasmSttContent',
  },
  {
    name: 'offscreen',
    entry: resolve(rootDir, 'src/offscreen/index.ts'),
    outFile: 'offscreen/offscreen.js',
    format: 'es',
  },
  {
    name: 'options',
    entry: resolve(rootDir, 'src/options/index.ts'),
    outFile: 'options/options.js',
    format: 'es',
  },
  {
    name: 'site-access',
    entry: resolve(rootDir, 'src/options/site-access.ts'),
    outFile: 'options/site-access.js',
    format: 'es',
  },
  {
    name: 'worker',
    entry: resolve(rootDir, 'src/workers/stt.worker.ts'),
    outFile: 'workers/stt.worker.js',
    format: 'es',
  },
];

async function runBuild() {
  if (!isWatch && existsSync(distDir)) {
    rmSync(distDir, { recursive: true, force: true });
  }
  mkdirSync(distDir, { recursive: true });
  copyStaticAssets();

  for (const target of targets) {
    console.log(`[build] Bundling ${target.name} -> dist/${target.outFile}`);
    await build({
      root: rootDir,
      configFile: false,
      logLevel: 'warn',
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
      resolve: {
        conditions: ['browser', 'module', 'import', 'default'],
      },
      build: {
        outDir: distDir,
        emptyOutDir: false,
        target: 'es2022',
        sourcemap: false,
        minify: 'esbuild',
        assetsInlineLimit: 0,
        watch: isWatch ? {} : null,
        rollupOptions: {
          input: target.entry,
          output: {
            format: target.format,
            name: target.globalName,
            entryFileNames: target.outFile,
            assetFileNames: 'ort/[name][extname]',
            inlineDynamicImports: true,
          },
        },
      },
    });
  }

  console.log('[build] Done! Unpacked Chrome MV3 extension is ready at ./dist');
}

runBuild().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
