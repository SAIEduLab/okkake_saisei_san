import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');

function readPackageVersion(): string {
  const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || !('version' in parsed)) {
    throw new Error('package.json に version フィールドがありません。');
  }
  const version = parsed.version;
  if (typeof version !== 'string' || version === '') {
    throw new Error('package.json の version が不正です。');
  }
  return version;
}

async function runBuild(): Promise<void> {
  const version = readPackageVersion();
  fs.mkdirSync(distDir, { recursive: true });

  const appJsPath = path.join(distDir, 'app.js');
  await esbuild.build({
    entryPoints: [path.join(srcDir, 'main.ts')],
    outfile: appJsPath,
    bundle: true,
    format: 'iife',
    target: ['chrome110'],
    charset: 'utf8',
    minify: false,
    legalComments: 'none',
    define: {
      APP_VERSION: JSON.stringify(version)
    }
  });

  const bundledJs = fs.readFileSync(appJsPath, 'utf8').replaceAll('\r\n', '\n');
  if (/<\/script/i.test(bundledJs)) {
    throw new Error('バンドル済み JS に </script 文字列が含まれています。安全に埋め込めません。');
  }
  const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8').replaceAll('\r\n', '\n').trim();
  if (/<\/style/i.test(css)) {
    throw new Error('CSS に </style 文字列が含まれています。安全に埋め込めません。');
  }
  const template = fs.readFileSync(path.join(srcDir, 'template.html'), 'utf8').replaceAll('\r\n', '\n');

  const html = template
    .replace('/*__STYLES__*/', () => css)
    .replace('/*__SCRIPT__*/', () => bundledJs.trim())
    .replaceAll('__VERSION__', version);

  if (html.includes('/*__STYLES__*/') || html.includes('/*__SCRIPT__*/') || html.includes('__VERSION__')) {
    throw new Error('HTML テンプレートのプレースホルダ置換が未完了です。');
  }

  const indexOut = path.join(distDir, 'index.html');
  const namedOut = path.join(distDir, 'おっかけ再生さん.html');
  fs.writeFileSync(indexOut, html, 'utf8');
  fs.writeFileSync(namedOut, html, 'utf8');
  console.log(`Built ${path.relative(rootDir, namedOut)} and ${path.relative(rootDir, indexOut)} (${Buffer.byteLength(html, 'utf8')} bytes)`);
}

await runBuild();
