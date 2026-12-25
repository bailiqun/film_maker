'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {compileFunction} = require('node:vm');
const {createRequire} = require('node:module');
const {createThumbnailHandler} = require('../canvas-thumbnails');

const run = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...args]);

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-previews-'));
  t.after(() => fs.rm(base, {recursive:true, force:true}));
  const root = path.join(base, 'src', 'FilmStudio');
  const project = path.join(root, 'projects', 'film'), workspace = path.join(root, 'workspace');
  await fs.mkdir(project, {recursive:true});
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(root,'config.json'), JSON.stringify({port:5179, mcpWorkspace:'workspace'}));
  const filename = require.resolve('../server'), localRequire = createRequire(filename);
  let handler;
  const http = {createServer(fn){ handler = fn; return {on(){}, listen(){}}; }};
  const init = compileFunction(await fs.readFile(filename, 'utf8'), ['require', '__dirname', 'console'], {filename});
  init(name => name === 'http' ? http : localRequire(name), root, {log(){}});
  const get = (rel, headers = {}) => new Promise(resolve => {
    const req = {method:'GET', url:'/thumbs/film/' + rel, headers:{host:'localhost:5179', ...headers}};
    handler(req, {
      writeHead(status, headers){Object.assign(this, {status, headers});},
      end(data){resolve({status:this.status, headers:this.headers, data});}
    });
  });
  return {base, project, workspace, get};
}

test('canvas image previews keep alpha and aspect, revalidate and invalidate on source replacement', async t => {
  const {project, get} = await fixture(t);
  const source = path.join(project, '试 镜.png'), url = encodeURIComponent(path.basename(source));
  run('-f','lavfi','-i','color=c=cyan@0.5:size=1280x720,format=rgba','-frames:v','1',source);
  const {status, headers, data} = await get(url + '?t=1');
  assert.equal(status, 200);
  assert.equal(headers['Content-Type'], 'image/webp');
  assert.equal(headers['X-Original-Width'], 1280);
  assert.equal(headers['X-Original-Height'], 720);
  const decoded = execFileSync('ffmpeg', ['-v','error','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-'], {input:data});
  assert.equal(decoded.length, 640 * 360 * 4);
  assert.ok(Math.abs(decoded[3] - 127) < 3);
  const conditional = {'if-none-match':headers.ETag};
  assert.equal((await get(url, conditional)).status, 304);
  run('-y','-f','lavfi','-i','color=c=red:size=90x160','-frames:v','1',source);
  const updated = await get(url, conditional);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.ETag, headers.ETag);
  assert.equal(updated.headers['X-Original-Width'], 90);
  assert.equal(updated.headers['X-Original-Height'], 160);
  assert.deepEqual(await fs.readdir(project), ['试 镜.png']);
});

test('video poster is a single WebP frame and uses the displayed orientation for MCP material', async t => {
  const {project, workspace, get} = await fixture(t);
  const original = path.join(project, 'video.mp4');
  run('-f','lavfi','-i','color=c=red:s=960x540:d=0.2','-c:v','libx264',original);
  run('-display_rotation:v:0','90','-i',original,'-c','copy',path.join(workspace,'clip.mp4'));
  const {status, headers, data} = await get('mcp%3Aclip.mp4');
  assert.equal(status, 200);
  assert.equal(headers['X-Original-Width'], 540);
  assert.equal(headers['X-Original-Height'], 960);
  const decoded = execFileSync('ffprobe', ['-v','error','-show_entries','stream=width,height','-of','csv=p=0','pipe:0'], {input:data});
  assert.equal(decoded.toString().trim(), '360,640');
  assert.equal(data.readUInt32LE(4) + 8, data.length);
});

test('rejects untrusted requests, bad paths and unsupported or corrupt inputs before returning images', async t => {
  const {project, workspace, get} = await fixture(t);
  await fs.writeFile(path.join(project,'bad.jpg'), 'broken');
  await fs.writeFile(path.join(project,'notes.txt'), 'x');
  await fs.symlink(workspace, path.join(project,'link'));
  await fs.symlink('bad.jpg', path.join(project,'indirect.jpg'));
  assert.equal((await get('bad.jpg', {origin:'https://other.test'})).status, 403);
  assert.equal((await get('bad.jpg')).status, 422);
  assert.equal((await get('notes.txt')).status, 415);
  assert.equal((await get('missing.jpg')).status, 404);
  for (const name of ['link/a.png','indirect.jpg','mcp%3A..%2Fhidden.jpg','assets%2F..%2Fbad.jpg']) {
    assert.equal((await get(name)).status, 400, name);
  }
});

test('identical requests share a single conversion, queued work is bounded, cached files survive a restart', async t => {
  const {base, project} = await fixture(t);
  const cache = path.join(base, 'cache');
  const files = Array.from({length:6}, (_,i) => path.join(project,i + '.png'));
  await Promise.all(files.map(file => fs.writeFile(file,'x')));
  const data = run('-f','lavfi','-i','color=c=red:s=16x16','-frames:v','1','-c:v','libwebp','-f','webp','pipe:1');
  let calls = 0, active = 0, peak = 0;
  const convert = async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 20));
    active--;
    return {width:16, height:16, data};
  };
  const request = (fn, file, destroyed = false) => fn({headers:{}}, {
    destroyed,
    writeHead(code){assert.equal(code, 200);},
    end(result){assert.deepEqual(result, data);}
  }, file);
  const first = createThumbnailHandler(cache, convert);
  await Promise.all([...files, ...files].map(file => request(first, file)));
  assert.equal(peak, 2);
  assert.equal(calls, files.length);
  const restarted = createThumbnailHandler(cache, convert);
  await Promise.all(files.map(file => request(restarted, file)));
  assert.equal(calls, files.length);
  await fs.writeFile(files[0], 'updated');
  await request(restarted, files[0], true);
  assert.equal(calls, files.length);
  await request(restarted, files[0]);
  assert.equal(calls, files.length + 1);
});
