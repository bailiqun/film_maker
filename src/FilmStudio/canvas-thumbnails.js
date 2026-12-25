'use strict';
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');

const error = (code, message) => Object.assign(new Error(message), {code});
const hash = value => createHash('sha256').update(value).digest('hex');
const version = (file, st) => hash(`v2:${file}:${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
const isWebP = data => data.length > 12 && data.toString('ascii', 0, 4) === 'RIFF' &&
  data.toString('ascii', 8, 12) === 'WEBP' && data.readUInt32LE(4) + 8 === data.length;

// Decode one frame in a child process. Pass a checked file descriptor, not a
// user-controlled URL, image sequence or playlist. showinfo runs after autorotation.
function renderThumbnail(fd) {
  return new Promise((resolve, reject) => {
    const args = [
      '-nostdin', '-hide_banner', '-nostats', '-threads', '1', '-filter_threads', '1',
      '-protocol_whitelist', 'file', '-format_whitelist', 'png_pipe,jpeg_pipe,webp_pipe,gif,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
      '-i', '/dev/fd/3', '-map', '0:V:0', '-an', '-sn', '-dn',
      '-vf', "showinfo=checksum=0,scale='min(iw,640)':'min(ih,640)':force_original_aspect_ratio=decrease,setsar=1",
      '-frames:v', '1', '-threads', '1', '-c:v', 'libwebp', '-compression_level', '1',
      '-quality', '80', '-f', 'webp', 'pipe:1'
    ];
    const child = spawn('ffmpeg', args, {stdio:['ignore', 'pipe', 'pipe', fd], timeout:15000, killSignal:'SIGKILL'});
    const chunks = [];
    let info = '', size = 0;
    child.stdout.on('data', data => {
      size += data.length;
      if (size > 2 * 1024 * 1024) child.kill('SIGKILL');
      else chunks.push(data);
    });
    child.stderr.setEncoding('utf8').on('data', text => { if (info.length < 131072) info += text; });
    child.on('error', () => reject(error(503, '缩略图服务不可用，请检查 ffmpeg')));
    child.on('close', code => {
      const dims = /^\[Parsed_showinfo_[^\n]+?\bs:(\d+)x(\d+)/m.exec(info);
      const data = Buffer.concat(chunks);
      if (code !== 0 || !dims || !isWebP(data)) return reject(error(422, '无法生成素材预览'));
      resolve({width:Number(dims[1]), height:Number(dims[2]), data});
    });
  });
}

// One atomic cache entry per source path, replaced when its version changes.
// Keep dimensions together with the bytes so a warm hit needs no media probe.
async function readCache(file, tag) {
  try {
    const bytes = await fs.readFile(file);
    const end = bytes.indexOf(10);
    if (end < 0 || end > 256) return;
    const meta = JSON.parse(bytes.toString('utf8', 0, end));
    const data = bytes.subarray(end + 1);
    if (meta.tag === tag && meta.width && meta.height && isWebP(data)) return {...meta, data};
  } catch { /* Missing or damaged cache. */ }
}

async function saveCache(file, tag, {width, height, data}) {
  const tmp = file + '.' + randomUUID();
  try {
    await fs.mkdir(path.dirname(file), {recursive:true});
    const header = Buffer.from(JSON.stringify({tag, width, height}) + '\n');
    await fs.writeFile(tmp, Buffer.concat([header, data]), {flag:'wx', mode:0o600});
    await fs.rename(tmp, file);
  } catch {
    // A read-only cache must not stop a preview that already decoded.
    await fs.unlink(tmp).catch(() => {});
  }
}

function createThumbnailHandler(directory, render = renderThumbnail) {
  const pending = new Map(), waiting = [];
  let active = 0;
  async function load(file, tag, clients) {
    const destination = path.join(directory, hash(file) + '.thumb');
    const cached = await readCache(destination, tag);
    if (cached) return cached;
    if (active < 2) active++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      if (clients.every(res => res.destroyed)) return;
      const input = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const unchanged = async () => version(file, await input.stat({bigint:true})) === tag;
      let preview;
      try {
        if (!await unchanged()) throw error(409, '素材已变化');
        preview = await render(input.fd);
        if (!await unchanged()) throw error(409, '素材已变化');
      } finally { await input.close(); }
      await saveCache(destination, tag, preview);
      return preview;
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
    }
  }

  return async function thumbnail(req, res, file) {
    if (!/\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i.test(file)) throw error(415, '不支持的素材类型');
    const st = await fs.lstat(file, {bigint:true});
    if (!st.isFile()) throw error(400, '无效的素材文件');
    const tag = version(file, st);
    const headers = {'Cache-Control':'private, no-cache', 'ETag':'"' + tag + '"'};
    if (req.headers['if-none-match'] === headers.ETag) {
      res.writeHead(304, headers);
      return res.end();
    }
    let job = pending.get(tag);
    if (!job) {
      const clients = [];
      job = {clients, promise:load(file, tag, clients).finally(() => pending.delete(tag))};
      pending.set(tag, job);
    }
    job.clients.push(res);
    const preview = await job.promise;
    if (!preview || res.destroyed) return;
    res.writeHead(200, {...headers, 'Content-Type':'image/webp', 'Content-Length':preview.data.length,
      'X-Original-Width':preview.width, 'X-Original-Height':preview.height});
    res.end(preview.data);
  };
}

module.exports = {createThumbnailHandler};
