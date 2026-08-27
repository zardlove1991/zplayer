import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const dist = new URL('../dist/', import.meta.url);

async function readPage(path) {
  return readFile(new URL(path, dist), 'utf8');
}

test('renders the default Chinese landing page', async () => {
  const html = await readPage('index.html');

  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /跨端媒体工作台/);
  assert.match(html, /视频、音乐、小说、漫画与直播/);
  assert.match(html, /https:\/\/github\.com\/zardlove1991\/zplayer-release\/releases\/latest/);
});

test('renders the English landing page under /en/', async () => {
  const html = await readPage('en/index.html');

  assert.match(html, /<html lang="en">/);
  assert.match(html, /Cross-platform media workbench/);
  assert.match(html, /Video, music, novels, comics, and live channels/);
});

test('uses the GitHub Pages base path for generated assets and metadata', async () => {
  const html = await readPage('index.html');

  assert.match(html, /rel="canonical" href="https:\/\/zardlove1991\.github\.io\/zplayer-release\/"/);
  assert.match(html, /href="\/zplayer-release\/favicon\.svg"/);
  assert.doesNotMatch(html, /(?:src|href)="\/_assets\//);
  assert.match(html, /(?:src|href)="\/zplayer-release\/_assets\//);
});
