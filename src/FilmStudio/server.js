#!/usr/bin/env node
// FilmStudio 本地画布服务：零依赖，Node 18+。
//   node server.js          → 只开画布网页 http://localhost:5179
//   node server.js --mcp    → 同时在 stdio 上提供 MCP 工具（给 Claude 桌面版用），并开画布网页
// HTTP MCP 端点：POST http://localhost:5179/mcp
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const https = require('https');
const { URL } = require('url');
const { checkFilmWorkflow } = require('./film-workflow');

const MCP_STDIO = process.argv.includes('--mcp');
const log = (...a) => (MCP_STDIO ? console.error : console.log)(...a);

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const DEFAULT_CONFIG = {
  port: 5178,
  projectsDir: 'projects',
  mcpUrl: 'http://127.0.0.1:6667/mcp',
  // mymcp 的 output_path 相对它自己的工作区；填上绝对路径，画布才能显示和收入 mymcp 生成的文件（mcp: 前缀）。
  mcpWorkspace: '../../.runtime/mcp/workspace'
};
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (_) {}
  const config = Object.assign({}, DEFAULT_CONFIG, cfg);
  if (config.mcpWorkspace) config.mcpWorkspace = path.resolve(ROOT, config.mcpWorkspace);
  return config;
}
let CONFIG = loadConfig();
const PROJECTS = () => path.resolve(ROOT, CONFIG.projectsDir);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8', '.yml': 'text/plain; charset=utf-8', '.fountain': 'text/plain; charset=utf-8', '.jsonl': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac'
};
const TEXT_EXT = /\.(md|txt|fountain|ya?ml|json|csv)$/i;
const NODE_W = 280;

function send(res, code, body, type) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type || (isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8'), 'Cache-Control': 'no-store' });
  res.end(data);
}
function bad(res, code, msg) { send(res, code, { error: msg }); }
const err = (msg, code = 400) => Object.assign(new Error(msg), { code });

function readBody(req, limit = 1024 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(err('too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const safeId = s => /^[a-zA-Z0-9_\-一-龥]+$/.test(s || '');
function projectDir(id) {
  if (!safeId(id)) throw err('bad project id: ' + id);
  return path.join(PROJECTS(), id);
}
function within(base, rel) {
  const abs = path.resolve(base, rel || '');
  if (abs !== base && !abs.startsWith(base + path.sep)) throw err('path escapes folder');
  return abs;
}
const inProject = (id, rel) => within(projectDir(id), rel);
// 节点 file 字段：普通相对路径在工程内；"mcp:xxx" 指向 mymcp 工作区。
function resolveFile(id, rel) {
  if (rel && rel.startsWith('mcp:')) {
    if (!CONFIG.mcpWorkspace) throw err('mcpWorkspace 未设置，无法读取 ' + rel, 404);
    return within(path.resolve(CONFIG.mcpWorkspace), rel.slice(4));
  }
  return inProject(id, rel);
}

async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + Math.random().toString(36).slice(2, 6);
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

// ---------- 工程读写（同一进程内按工程串行） ----------
const locks = new Map();
function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(id, next.catch(() => {}));
  return next;
}
const geometryKeys = ['x', 'y', 'w', 'h'];
function geometry(node) {
  return Object.fromEntries(geometryKeys.filter(k => node[k] !== undefined).map(k => [k, node[k]]));
}
function withGeneratedLayout(project) {
  const previous = new Map((project.layoutUndo || []).map(change => [change.id, change.before]));
  for (const node of project.nodes || []) {
    node.generatedLayout ??= geometry(previous.get(node.id) || node);
  }
  return project;
}
async function loadProject(id) {
  try { return withGeneratedLayout(JSON.parse(await fsp.readFile(inProject(id, 'project.json'), 'utf8'))); }
  catch (e) { if (e.code === 'ENOENT') throw err('工程不存在：' + id, 404); throw e; }
}
async function saveProject(id, p) {
  p.updated = new Date().toISOString();
  await writeAtomic(inProject(id, 'project.json'), JSON.stringify(p, null, 2));
  return (await fsp.stat(inProject(id, 'project.json'))).mtimeMs;
}
function mutate(id, fn) {
  return withLock(id, async () => { const p = await loadProject(id); p.nodes = p.nodes || []; const r = await fn(p); await saveProject(id, p); return r; });
}

// ---------- 过程日志 events.jsonl（只追加） ----------
async function appendEvent(id, ev) {
  const e = Object.assign({ t: new Date().toISOString(), actor: 'claude' }, ev);
  await fsp.appendFile(inProject(id, 'events.jsonl'), JSON.stringify(e) + '\n');
  return e;
}
const activeGenerations = new Set();
const generationKey = (project, node) => JSON.stringify([project, node]);
async function readEvents(id, { since, node, limit } = {}) {
  let txt = '';
  try { txt = await fsp.readFile(inProject(id, 'events.jsonl'), 'utf8'); } catch (_) { return []; }
  let evs = txt.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const latestGeneration = new Map();
  for (const event of evs) {
    if (event.node && ['generate_start','generated','generate_failed','node_removed'].includes(event.type)) {
      latestGeneration.set(event.node, event);
    }
  }
  const interrupted = new Set([...latestGeneration.values()].filter(event =>
    event.type === 'generate_start' && !activeGenerations.has(generationKey(id,event.node))
  ));
  evs = evs.map(event => interrupted.has(event) ? {
    ...event, type:'generate_failed', summary:'生成连接已中断，工作台未收到结果。可在原节点重试。'
  } : event);
  if (since) evs = evs.filter(e => e.t > since);
  if (node) evs = evs.filter(e => e.node === node);
  if (limit) evs = evs.slice(-limit);
  return evs;
}
const clip = (s, n = 80) => { s = String(s || '').replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n) + '…' : s; };
// 画布页面保存时，比较前后两版，把有意义的改动记成用户事件。
function diffEvents(a, b) {
  const out = []; const A = new Map((a.nodes || []).map(n => [n.id, n]));
  const B = new Map((b.nodes || []).map(n => [n.id, n]));
  for (const [id, n] of B) {
    const o = A.get(id);
    if (!o) { out.push({ type: 'node_created', node: id, summary: `新建${n.kind === 'group' ? '分组' : '节点'}「${n.title}」` }); continue; }
    if ((o.status || 'draft') !== (n.status || 'draft')) out.push({ type: 'status', node: id, summary: `状态：${o.status || 'draft'} → ${n.status}`, status: n.status });
    if ((o.notes || '') !== (n.notes || '')) out.push({ type: 'feedback', node: id, summary: `意见：${clip(n.notes)}`, notes: n.notes });
    const op = (o.gen || {}).prompt || '', np = (n.gen || {}).prompt || '';
    if (op !== np) out.push({ type: 'prompt_edit', node: id, summary: `改了提示词（${op.length}→${np.length} 字）`, prompt: np });
    if (JSON.stringify((o.gen || {}).params || {}) !== JSON.stringify((n.gen || {}).params || {}) || (o.gen || {}).model !== (n.gen || {}).model) out.push({ type: 'params_edit', node: id, summary: '改了生成参数', params: (n.gen || {}).params, model: (n.gen || {}).model });
    const or = new Set((o.refs || []).map(r => r.id)), nr = new Set((n.refs || []).map(r => r.id));
    for (const r of nr) if (!or.has(r)) out.push({ type: 'link', node: id, ref: r, summary: `新增引用 ${r}` });
    for (const r of or) if (!nr.has(r)) out.push({ type: 'unlink', node: id, ref: r, summary: `移除引用 ${r}` });
    if ((o.file || '') !== (n.file || '')) out.push({ type: 'file', node: id, summary: `当前文件 → ${n.file || '无'}`, file: n.file });
    if (o.title !== n.title) out.push({ type: 'rename', node: id, summary: `改名：${o.title} → ${n.title}` });
  }
  for (const [id, o] of A) if (!B.has(id)) out.push({ type: 'node_removed', node: id, summary: `移除「${o.title}」` });
  return out;
}

async function listProjects() {
  await fsp.mkdir(PROJECTS(), { recursive: true });
  const out = [];
  for (const d of await fsp.readdir(PROJECTS(), { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const pj = path.join(PROJECTS(), d.name, 'project.json');
    try {
      const st = await fsp.stat(pj);
      const p = JSON.parse(await fsp.readFile(pj, 'utf8'));
      out.push({ id: d.name, name: p.name || d.name, mtime: st.mtimeMs, nodes: (p.nodes || []).length });
    } catch (_) {}
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
async function createProject(name, id) {
  id = id || 'p' + Date.now().toString(36);
  if (!safeId(id)) throw err('工程 id 只能用字母、数字、中文、- 和 _');
  if (fs.existsSync(inProject(id, 'project.json'))) throw err('工程已存在：' + id, 409);
  const project = { schema: 1, id, name: name || '未命名工程', created: new Date().toISOString(), updated: '', nodes: [] };
  await fsp.mkdir(projectDir(id), { recursive: true });
  await saveProject(id, project);
  await appendEvent(id, { type: 'project_created', summary: `创建工程「${project.name}」` });
  return id;
}

// ---------- 布局：没给坐标的节点自动摆放 ----------
const nodeHeightGuess = n => n.kind === 'text' ? 240 : n.kind === 'audio' ? 200 : 330;
function insideGroup(g, n) { return n.kind !== 'group' && n.x >= g.x && n.y >= g.y && n.x < g.x + (g.w || 620) && n.y < g.y + (g.h || 400); }
const layoutStoryboard = require('./app/storyboard-layout');
const CastLayout = require('./app/cast-layout');
function autoPlace(p, node, groupId) {
  const groups = p.nodes.filter(n => n.kind === 'group');
  const right = p.nodes.length ? Math.max(...p.nodes.map(n => n.x + (n.w || (n.kind === 'group' ? 620 : NODE_W)))) : -90;
  let g = groups.find(n => n.id === (groupId || node.parentGroup));
  if (groupId === null || (node.kind === 'group' && !g)) {
    node.x ??= right + 90;
    node.y ??= -20;
    if (node.kind === 'group') { node.w ||= 340; node.h ||= 160; }
    return;
  }
  const titles = { text: '文档', image: '图片资产', video: '视频 / 镜头', audio: '声音' };
  const title = titles[node.kind];
  if (!g) {
    g = groups.find(n => n.autoKind === node.kind || n.title === title);
    if (!g) {
      g = { id: 'g' + Math.random().toString(36).slice(2, 8), kind: 'group', title,
        autoKind: node.kind, x: right + 90, y: -20, w: 340, h: 160 };
      p.nodes.unshift(g);
    }
  }
  node.parentGroup = g.id;
  const members = p.nodes.filter(n => n.parentGroup === g.id || (!n.parentGroup && insideGroup(g,n)));
  const height = n => n.kind === 'group' ? n.h || 160 : nodeHeightGuess(n);
  if (node.kind === 'group') {
    node.w ||= 340;
    node.h ||= 160;
  }
  const cards = members.filter(n => n.kind !== 'group');
  let line = [];
  if (node.kind !== 'group' && (g.layout === 'rows' || node.layoutRow != null)) {
    node.layoutRow ??= Math.max(0, ...cards.map(n => n.layoutRow ?? 0));
    line = cards.filter(n => (n.layoutRow ?? 0) === node.layoutRow);
    if (line.length && line.length % 4 === 0) line = [];
    else line = line.slice(-((line.length % 4) || 4));
  }
  node.x ??= line.length ? Math.max(...line.map(n => n.x + (n.w || NODE_W))) + 24 : g.x + 26;
  node.y ??= line.length ? line[0].y : Math.max(g.y + 48, ...members.map(n => n.y + height(n) + 48));
  const descendants = parent => p.nodes.filter(n => n.parentGroup === parent.id ||
    (!n.parentGroup && insideGroup(parent,n) && !groups.some(inner =>
      inner.parentGroup === parent.id && insideGroup(inner,n))));
  function shift(n, dx, dy){
    const nested = n.kind === 'group' ? descendants(n) : [];
    n.x += dx; n.y += dy;
    for (const child of nested) shift(child, dx, dy);
  }
  let content = [node];
  const visited = new Set();
  while (g && !visited.has(g.id)) {
    visited.add(g.id);
    const oldW = g.w || 340, oldH = g.h || 160;
    g.w = Math.max(oldW, ...content.map(n => n.x + (n.w || NODE_W) + 26 - g.x));
    g.h = Math.max(oldH, ...content.map(n => n.y + height(n) + 32 - g.y));
    const parent = groups.find(n => n.id === g.parentGroup);
    if (parent && g.h > oldH) {
      for (const sibling of descendants(parent).filter(n => n.id !== g.id && n.y >= g.y + oldH))
        shift(sibling, 0, g.h - oldH);
    }
    if (!parent && g.h > oldH) {
      for (const sibling of groups.filter(n => !n.parentGroup && n.y >= g.y + oldH &&
        n.x < g.x + g.w && n.x + (n.w || 620) > g.x)) shift(sibling, 0, g.h - oldH);
    }
    if (!parent && g.w > oldW) {
      for (const sibling of groups.filter(n => !n.parentGroup && n.x >= g.x + oldW))
        shift(sibling, g.w - oldW, 0);
    }
    g = parent;
    if (g) content = descendants(g);
  }
}

// ---------- 静态文件（支持 Range） ----------
async function serveFile(req, res, abs) {
  let st;
  try { st = await fsp.stat(abs); } catch (_) { return bad(res, 404, 'not found'); }
  if (!st.isFile()) return bad(res, 404, 'not a file');
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
  fs.createReadStream(abs).pipe(res);
}

// ---------- 调用 mymcp（Streamable HTTP 客户端） ----------
let rpcId = 1;
async function upPost(msg) {
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' };
  const url = new URL(CONFIG.mcpUrl);
  const transport = url.protocol === 'https:' ? https : http;
  const body = JSON.stringify(msg);
  headers['Content-Length'] = Buffer.byteLength(body);
  const { status, responseHeaders, text } = await new Promise((resolve, reject) => {
    const request = transport.request(url, { method: 'POST', headers }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, responseHeaders: response.headers, text }));
    });
    request.on('error', reject);
    request.end(body);
  });
  if (status === 202 || msg.id === undefined) return null;
  if (status < 200 || status >= 300) throw new Error(`mymcp HTTP ${status}: ${text.slice(0, 300)}`);
  if ((responseHeaders['content-type'] || '').includes('text/event-stream')) {
    let last = null;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      try { const j = JSON.parse(line.slice(5).trim()); if (j.id === msg.id) last = j; } catch (_) {}
    }
    if (!last) throw new Error('mymcp: 事件流里没有结果');
    return last;
  }
  return JSON.parse(text);
}
async function videoCapabilities(){
  const url=new URL('/health',CONFIG.mcpUrl);
  const {video_provider:provider}=await new Promise((resolve,reject)=>{
    const req=(url.protocol==='https:'?https:http).get(url,res=>{
      let body='';
      res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('error',reject);
      res.on('end',()=>{try{resolve(JSON.parse(body));}catch(e){reject(e);}});
    });
    req.setTimeout(2500,()=>req.destroy(new Error('视频服务连接超时')));
    req.on('error',reject);
  });
  if(provider==='volcengine') return {'seedance-2.0':{image:1,audio:3,audioNeedsImage:true}};
  if(provider==='beiyan') return Object.fromEntries(['seedance-2.0','seedance-2.0-fast','seedance-2.0-mini','seedance-2.5'].map(model=>
    [model,model==='seedance-2.5'?{image:30,audio:3}:{image:9,audio:0}]));
  throw err('未识别的视频提供方');
}
async function upCall(name, args) {
  const initialization = await upPost({ jsonrpc: '2.0', id: rpcId++, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'filmstudio', version: '0.2.0' } } });
  if (initialization?.error) throw new Error('Movie MCP 初始化失败：' + JSON.stringify(initialization.error));
  await upPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const response = await upPost({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } });
  if (response.error) throw new Error(JSON.stringify(response.error));
  return response.result;
}
function resultJson(result) {
  const t = (result && result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  try { return JSON.parse(t); } catch (_) { return { text: t }; }
}

// 把一个文件收进工程，记成节点的新版本
async function addVersion(id, nodeId, srcAbs, meta) {
  return mutate(id, async p => {
    const n = p.nodes.find(x => x.id === nodeId); if (!n) throw err('节点不存在：' + nodeId, 404);
    n.versions = n.versions || [];
    if (n.file && !n.versions.some(version => version.file === n.file)) {
      n.versions.push({ v: n.versions.length + 1, file: n.file, note: '原有素材' });
    }
    const v = n.versions.length + 1;
    const rel = `assets/gen/${n.id}-v${v}${path.extname(srcAbs) || ''}`;
    await fsp.mkdir(path.dirname(inProject(id, rel)), { recursive: true });
    await fsp.copyFile(srcAbs, inProject(id, rel));
    n.versions.push(Object.assign({ v, file: rel, time: new Date().toISOString() }, meta));
    n.file = rel;
    if (meta.workflowFingerprint || !n.status || n.status === 'draft' || n.status === 'rejected') n.status = 'review';
    return { node: n.id, version: v, file: rel };
  });
}

async function generate(id, nodeId, actor = 'user') {
  const key = generationKey(id,nodeId);
  if (activeGenerations.has(key)) throw err('这个节点正在生成',409);
  activeGenerations.add(key);
  try {
    return await runGeneration(id,nodeId,actor);
  } finally {
    activeGenerations.delete(key);
  }
}

async function runGeneration(id, nodeId, actor) {
  CONFIG = loadConfig();
  if (!CONFIG.mcpWorkspace) throw err('config.json 里的 mcpWorkspace 还没填：需要 mymcp 工作区的绝对路径，才能把生成结果收进工程。');
  const project = await loadProject(id);
  const node = (project.nodes || []).find(n => n.id === nodeId);
  if (!node) throw err('节点不存在：' + nodeId, 404);
  const gen = node.gen || {};
  if (!gen.prompt) throw err('这个节点没有提示词');
  const tool = gen.tool || (['video','audio'].includes(node.kind) ? node.kind : 'image');
  const workflow = tool === 'video' ? await checkFilmWorkflow(
    project, node,
    async file => {
      const stat = await fsp.stat(resolveFile(id, file)).catch(() => null);
      return stat?.isFile() ? [stat.size, stat.mtimeMs] : null;
    },
    message => err('影视制作关卡：' + message, 409)
  ) : null;
  const ext = tool === 'video' ? '.mp4' : ['audio','gen_audio'].includes(tool) ? '.mp3' : '.png';
  const history = node.versions || [];
  const unversioned = node.file && !history.some(version => version.file === node.file);
  const vno = history.length + (unversioned ? 2 : 1);
  const outRel = `filmstudio/${id}/${node.id}-v${vno}-${require('node:crypto').randomUUID()}${ext}`;
  const args = Object.assign({}, gen.params || {}, { prompt: gen.prompt, output_path: outRel });
  if (gen.model) args.model = gen.model;
  if (tool === 'video' && args.draft === true) args.resolution = '480p';
  const stage = async src => {
    const rel = `filmstudio/${id}/refs/${src.id}-${path.basename(src.file).replace(/^mcp:/, '')}`;
    const dst = path.join(CONFIG.mcpWorkspace, rel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.copyFile(resolveFile(id, src.file), dst);
    return rel;
  };
  const refImgs = [], refAuds = [], used = [];
  const refs = workflow
    ? [workflow.frame, ...workflow.audio].map(source => ({ id: source.id }))
    : node.refs || [];
  const promptRefsManaged = gen.promptRefsManaged || /\{\{(?:image|audio):[^{}]+\}\}/.test(gen.prompt);
  if (workflow || promptRefsManaged) {
    delete args.reference_image;
    delete args.reference_images;
    delete args.reference_audios;
  }
  const video = tool==='video';
  const caps = video ? (await videoCapabilities())[String(args.model||'seedance-2.0').toLowerCase()] :
    ['audio','gen_audio'].includes(tool) ? {audio:3} : {image:Infinity};
  if (!caps) throw err('当前提供方不支持这个视频模型');
  const inputs={image:[],audio:[]};
  const tokens=/\{\{(image|audio):([^{}]+)\}\}/g;
  const available=promptRefsManaged && !workflow ? new Map(project.nodes.map(n=>[n.id,n])) : new Map(refs.map(ref=>[ref.id,project.nodes.find(n=>n.id===ref.id)]));
  args.prompt=gen.prompt.replace(tokens,(_,kind,id)=>{
    const source=available.get(id);
    if(!caps[kind] || source?.kind!==kind || !source.file) throw err('所选模型或镜头绑定不支持此引用：'+id);
    if(!inputs[kind].includes(source)) inputs[kind].push(source);
    return (kind==='audio'?'@音频':'图片')+(inputs[kind].indexOf(source)+1);
  });
  for(const source of (workflow || !promptRefsManaged ? available.values() : [])){
    if(!source?.file || !inputs[source.kind]) continue;
    if(!caps[source.kind]){
      if(workflow) throw err('当前模型不支持镜头绑定的'+(source.kind==='audio'?'音频':'图片'));
      continue;
    }
    if(!inputs[source.kind].includes(source)) inputs[source.kind].push(source);
  }
  for(const kind of ['image','audio']){
    if(inputs[kind].length>(caps[kind]||0)) throw err('当前模型最多支持 '+caps[kind]+' 个'+(kind==='image'?'图片':'音频')+'引用');
  }
  if(caps.audioNeedsImage && inputs.audio.length && ((!inputs.image.length && !args.reference_image) || args.generate_audio===false))
    throw err('该视频模型引用音频时需要参考图，并开启生成声音');
  for(const src of inputs.image){refImgs.push(await stage(src));used.push(src.id);}
  for(const src of inputs.audio){refAuds.push(await stage(src));used.push(src.id);}
  if(refImgs.length){
    delete args.reference_image; delete args.reference_images;
    if(video && refImgs.length===1) args.reference_image=refImgs[0];
    else args.reference_images=refImgs;
  }
  if (refAuds.length) args.reference_audios = refAuds;
  await appendEvent(id, { actor, type: 'generate_start', node: nodeId, summary: `开始生成 v${vno}（mymcp ${tool}${refImgs.length ? `，参考图 ${refImgs.length} 张` : ''}）`, args: Object.assign({}, args, { prompt: clip(args.prompt, 200) }) });
  const started = Date.now();
  try {
    const result = await upCall({ image: 'gen_image', video: 'gen_video', audio: 'gen_audio' }[tool] || tool, args);
    const info = resultJson(result);
    if (result && result.isError) throw err('生成失败：' + (info.text || JSON.stringify(info)).slice(0, 500), 502);
    const produced = info.path || outRel;
    const abs = path.isAbsolute(produced) ? produced : path.join(CONFIG.mcpWorkspace, produced);
    const r = await addVersion(id, nodeId, abs, { prompt: gen.prompt, model: info.model || gen.model || '', params: gen.params || {}, refs: (node.refs || []).map(x => x.id), refsSent: used, workflowFingerprint: workflow?.fingerprint, seconds: Math.round((Date.now() - started) / 1000), source: 'mymcp:' + tool, provider: info.provider || '' });
    await appendEvent(id, { actor, type: 'generated', node: nodeId, summary: `生成完成 v${r.version}（${Math.round((Date.now() - started) / 1000)} 秒，${info.model || tool}）`, file: r.file });
    return Object.assign(r, { info });
  } catch (e) {
    await appendEvent(id, { actor, type: 'generate_failed', node: nodeId, summary: '生成失败：' + clip(e.message, 200) });
    throw e;
  }
}

// ---------- 给 Claude 用的 MCP 工具 ----------
const S = (props, req) => ({ type: 'object', properties: props, required: req || [] });
const str = d => ({ type: 'string', description: d });
const groupInput = { type: ['string', 'null'], description: '归属层级：创建时传直接父组的 ID（可为嵌套组），画布根层传 null。无需手算坐标。更新内容时省略以保留原归属。' };
const TOOLS = [
  { name: 'canvas_list_projects', description: '列出画布上的所有工程。', inputSchema: S({}) },
  { name: 'canvas_create_project', description: '新建工程（一部片子一个工程）。返回工程 id。', inputSchema: S({ name: str('工程名，如「厦门亲子民宿宣传片」'), id: str('可选，英文短 id，如 xiamen-promo') }, ['name']) },
  { name: 'canvas_focus_node', description: '通知已打开本工程的工作台平滑聚焦指定节点。先从画布确定节点 ID。', inputSchema: S({ project: str('工程 id'), node: str('目标节点 id') }, ['project','node']) },
  { name: 'canvas_list_groups', description: '查询本工程画布分组。返回组 ID、标题、从根到本组的标题路径、父组 ID 和直接成员数。省略 query 列出全部分组。', inputSchema: S({ project: str('工程 id'), query: str('可选，按组标题或路径关键词筛选') }, ['project']) },
  { name: 'canvas_get_project', description: '读取工程：所有节点（提示词、引用、状态、意见、当前文件、版本数）。每个步骤开始前先读，看用户在画布上改了什么、打回了什么。', inputSchema: S({ project: str('工程 id'), full: { type: 'boolean', description: 'true 时返回完整提示词和版本列表' } }, ['project']) },
  { name: 'canvas_upsert_node', description: '新建或更新一个节点（按 id 合并字段）。返修已有镜头时传 updateOnly:true 和原节点 id，只传需要修改的 gen、refs 等字段，随后在该 id 上生成新版本。kind: text|image|video|audio|group。生成类节点把提示词放在 gen.prompt，参数放 gen.params，工具放 gen.tool(image|video)。阶段组横向展开；创建人物或场景子组时传阶段 group，子组纵向追加；子组设 layout=rows 时素材并排；省略 group 时按文本、图片、视频、声音分组。refs 会整体替换，单独加引用用 canvas_link。', inputSchema: S({ project: str('工程 id'), node: { type: 'object', description: '{id?, kind, title, parentGroup?, sourceId?, layout?, layoutRow?, status?, tags?, text?, file?, gen?, refs?, notes?, x?, y?, w?, h?}' }, updateOnly: { type: 'boolean', description: '返修时设为 true，目标节点必须存在' }, group: groupInput, reason: str('为什么建/改这个节点，记进过程日志') }, ['project', 'node']) },
  { name: 'canvas_write_doc', description: '把一份文本（剧本、分镜表、审稿报告……）写成工程 docs/ 下的文件，并建/更新对应的文本节点。用于所有文本产出。', inputSchema: S({ project: str('工程 id'), path: str('docs/ 下的相对路径，如 01-script/screenplay.md'), content: str('完整文本'), node: { type: 'object', description: '{id, title, status?, tags?, refs?}' }, group: groupInput, reason: str('记进过程日志') }, ['project', 'path', 'content', 'node']) },
  { name: 'canvas_link', description: '让节点 to 引用节点 from（画布上画一条从 from 到 to 的线），role 写用途，如「主体·小兔」「环境1」「风格参考」。', inputSchema: S({ project: str('工程 id'), from: str('被引用的节点 id'), to: str('引用者节点 id'), role: str('用途') }, ['project', 'from', 'to']) },
  { name: 'canvas_generate', description: '用节点的 gen 设置调用 mymcp 生成（image→Seedream，video→Seedance），影视总控工程会校验定版资产和试拍，按首帧及音色绑定传参；结果收进工程，记为新版本和过程事件。视频可能要几分钟。', inputSchema: S({ project: str('工程 id'), node: str('节点 id') }, ['project', 'node']) },
  { name: 'canvas_attach_file', description: '把一个已有文件收进节点作为新版本：source 为 "mcp:<mymcp 工作区内相对路径>" 或本机绝对路径。用于直接调用 mymcp 工具生成的结果。', inputSchema: S({ project: str('工程 id'), node: str('节点 id'), source: str('文件来源'), prompt: str('生成这个文件用的提示词'), model: str('模型'), note: str('备注') }, ['project', 'node', 'source']) },
  { name: 'canvas_log', description: '往过程日志写一条事件：审核结论、关卡签字、决策理由、废片原因等。', inputSchema: S({ project: str('工程 id'), type: str('如 review / gate / decision / reject / note'), summary: str('一句话'), node: str('相关节点 id'), detail: str('可选，长说明') }, ['project', 'type', 'summary']) },
  { name: 'canvas_read_feedback', description: '读取用户在画布上的操作（改提示词、写意见、改状态、打回、改引用），可按时间过滤。每轮工作开始前调用。', inputSchema: S({ project: str('工程 id'), since: str('ISO 时间，只看这之后的') }, ['project']) },
  { name: 'canvas_events', description: '读取过程日志（全部角色的事件）。', inputSchema: S({ project: str('工程 id'), node: str('只看某个节点'), limit: { type: 'number' } }, ['project']) }
];

function summarizeNode(n, full) {
  const o = { id: n.id, kind: n.kind, title: n.title, status: n.status || 'draft', parentGroup: n.parentGroup ?? null, ...geometry(n) };
  if (n.sourceId) o.sourceId = n.sourceId;
  if (n.layout) o.layout = n.layout;
  if (n.kind === 'group') return Object.assign(o, { x: n.x, y: n.y, w: n.w, h: n.h });
  if (n.file) o.file = n.file;
  if (n.text) o.text = full ? n.text : clip(n.text, 200);
  if (n.gen) o.gen = full ? n.gen : Object.assign({}, n.gen, { prompt: clip(n.gen.prompt, 160) });
  if ((n.refs || []).length) o.refs = n.refs;
  if (n.notes) o.notes = n.notes;
  if ((n.tags || []).length) o.tags = n.tags;
  o.versions = full ? (n.versions || []) : (n.versions || []).length;
  return o;
}
function cleanNodeInput(node) {
  const allowed = ['id', 'kind', 'title', 'status', 'tags', 'text', 'file', 'gen', 'refs', 'notes', 'parentGroup', 'sourceId', 'layout', 'layoutRow', 'x', 'y', 'w', 'h'];
  const o = {}; for (const k of allowed) if (node[k] !== undefined) o[k] = node[k];
  if (o.kind && !['text', 'image', 'video', 'audio', 'group'].includes(o.kind)) throw err('kind 只能是 text|image|video|audio|group');
  if (o.status && !['draft', 'review', 'approved', 'rejected'].includes(o.status)) throw err('status 只能是 draft|review|approved|rejected');
  if (o.id && !/^[\w\-一-龥]+$/.test(o.id)) throw err('节点 id 只能用字母、数字、中文、- 和 _');
  return o;
}
async function upsertNode(id, input, group, reason, actor = 'claude', updateOnly = false) {
  const node = cleanNodeInput(input || {});
  const res = await mutate(id, async p => {
    let n = node.id && p.nodes.find(x => x.id === node.id);
    if (updateOnly && !n) throw err('返修必须指定已有节点 id', 404);
    if (updateOnly && (group !== undefined || ['x', 'y', 'w', 'h', 'parentGroup', 'file'].some(key => key in node))) {
      throw err('返修时只更新原节点的内容字段，结果文件请作为新版本挂载');
    }
    const original = new Map(p.nodes.map(item => [item.id, geometry(item)]));
    if (group !== undefined && group !== null && (typeof group !== 'string' || !group.trim())) throw err('group 必须为父组 ID 或 null');
    if (group !== undefined && node.parentGroup !== undefined && group !== node.parentGroup) throw err('group 与 node.parentGroup 不一致');
    const parentId = group === undefined ? node.parentGroup : group;
    if (parentId === null) node.parentGroup = null;
    if (parentId) {
      let parent = p.nodes.find(item => item.kind === 'group' && item.id === parentId);
      if (!parent) throw err('分组不存在：' + parentId);
      const seen = new Set([node.id]);
      while (parent) {
        if (seen.has(parent.id)) throw err('分组不能循环嵌套');
        seen.add(parent.id);
        parent = p.nodes.find(item => item.id === parent.parentGroup);
      }
      node.parentGroup = parentId;
    }
    if (node.sourceId != null) {
      const source = p.nodes.find(item => item.id === node.sourceId);
      if (!source || source.sourceId || source.id === node.id || source.kind === 'group' ||
          source.kind !== (node.kind || n?.kind) || p.nodes.some(item => item.sourceId === node.id && node.id))
        throw err('引用卡必须指向同类原始素材');
    }
    const created = !n;
    if (created) {
      n = Object.assign({ id: node.id || ((node.kind === 'group' ? 'g' : 'n') + Math.random().toString(36).slice(2, 8)), kind: 'text', title: '未命名', status: 'draft', refs: [], versions: [], tags: [] }, node);
      const parent = p.nodes.find(g => g.id === parentId);
      if (parent?.layout !== 'storyboard' && (n.x === undefined || n.y === undefined) &&
          !(n.x === undefined && n.y === undefined && CastLayout.place(p.nodes,n))) {
        autoPlace(p, n, parentId);
      }
      p.nodes.push(n);
      if (n.kind === 'group') p.nodes.sort((a, b) => (a.kind === 'group' ? 0 : 1) - (b.kind === 'group' ? 0 : 1));
    } else {
      const before = JSON.stringify({ s: n.status, p: n.gen && n.gen.prompt, notes: n.notes });
      if (node.gen) node.gen = Object.assign({}, n.gen || {}, node.gen);
      Object.assign(n, node);
      n._changed = before !== JSON.stringify({ s: n.status, p: n.gen && n.gen.prompt, notes: n.notes });
    }
    for (const r of n.refs || []) if (!p.nodes.some(x => x.id === r.id)) throw err(`引用的节点不存在：${r.id}`);
    if (created && n.parentGroup) {
      const byId = new Map(p.nodes.map(item => [item.id,item]));
      let board = byId.get(n.parentGroup);
      while (board && byId.get(board.parentGroup)?.layout === 'storyboard') board = byId.get(board.parentGroup);
      if (board?.layout === 'storyboard') layoutStoryboard(p.nodes, board.id);
    }
    // Record exactly what generation placed, including groups shifted by new assets.
    for (const item of p.nodes) {
      const old = original.get(item.id);
      if (!old) item.generatedLayout = geometry(item);
      else for (const key of geometryKeys) {
        if (old[key] !== item[key] || (item === n && node[key] !== undefined))
          item.generatedLayout[key] = item[key];
      }
    }
    const out = { id: n.id, created, parentGroup: n.parentGroup ?? null, x: n.x, y: n.y }; delete n._changed; return out;
  });
  await appendEvent(id, { actor, type: res.created ? 'node_created' : 'node_updated', node: res.id, summary: `${res.created ? '新建' : '更新'}「${input.title || res.id}」${reason ? '：' + reason : ''}`, fields: Object.keys(node).filter(k => !['x', 'y'].includes(k)) });
  return res;
}

const focusClients = new Map();

async function callTool(name, a) {
  a = a || {};
  switch (name) {
    case 'canvas_list_projects': return await listProjects();
    case 'canvas_create_project': { const id = await createProject(a.name, a.id); return { id, url: `http://localhost:${CONFIG.port}/#${id}` }; }
    case 'canvas_focus_node': {
      const project = await loadProject(a.project);
      const node = project.nodes.find(n => n.id === a.node);
      if (!node) throw err('此工程中没有该节点',404);
      const clients = focusClients.get(a.project);
      if (!clients?.size) throw err('请先在工作台打开此工程',409);
      for (const client of clients) client.write('data: '+JSON.stringify({node:node.id})+'\n\n');
      return {node:node.id,title:node.title,dispatched:true};
    }
    case 'canvas_list_groups': {
      const {nodes} = await loadProject(a.project);
      const groups = new Map(nodes.filter(n => n.kind === 'group').map(g => [g.id, g]));
      const counts = new Map();
      for (const n of nodes) counts.set(n.parentGroup, (counts.get(n.parentGroup) || 0) + 1);
      const query = String(a.query || '').trim().toLowerCase();
      return Array.from(groups.values(), g => {
        const path = [], seen = new Set();
        for (let item = g; item && !seen.has(item.id); item = groups.get(item.parentGroup)) {
          seen.add(item.id); path.unshift(item.title || item.id);
        }
        return { id: g.id, title: g.title, parentGroup: g.parentGroup ?? null, path, memberCount: counts.get(g.id) || 0 };
      }).filter(g => g.path.join(' / ').toLowerCase().includes(query));
    }
    case 'canvas_get_project': { const p = await loadProject(a.project); return { id: p.id, name: p.name, updated: p.updated, nodes: (p.nodes || []).map(n => summarizeNode(n, a.full)) }; }
    case 'canvas_upsert_node': return await upsertNode(a.project, a.node, a.group, a.reason, 'claude', a.updateOnly);
    case 'canvas_write_doc': {
      if (!TEXT_EXT.test(a.path)) throw err('文档要用 .md/.txt/.fountain/.yaml/.json 结尾');
      const rel = 'docs/' + a.path.replace(/^docs\//, '');
      const existed = await withLock(a.project, async () => {
        await loadProject(a.project);
        const file = inProject(a.project, rel);
        const exists = fs.existsSync(file);
        await writeAtomic(file, a.content);
        return exists;
      });
      const node = Object.assign({ kind: 'text' }, a.node || {}, { file: rel });
      const r = await upsertNode(a.project, node, a.group, (existed ? '改写 ' : '写入 ') + rel + (a.reason ? '：' + a.reason : ''));
      return Object.assign(r, { file: rel, chars: a.content.length });
    }
    case 'canvas_link': {
      await mutate(a.project, async p => {
        const t = p.nodes.find(n => n.id === a.to), f = p.nodes.find(n => n.id === a.from);
        if (!t || !f) throw err('节点不存在');
        t.refs = t.refs || [];
        const ex = t.refs.find(r => r.id === a.from);
        if (ex) ex.role = a.role || ex.role; else t.refs.push({ id: a.from, role: a.role || '' });
      });
      await appendEvent(a.project, { type: 'link', node: a.to, ref: a.from, summary: `${a.to} 引用 ${a.from}${a.role ? '（' + a.role + '）' : ''}` });
      return { ok: true };
    }
    case 'canvas_generate': return await generate(a.project, a.node, 'claude');
    case 'canvas_attach_file': {
      CONFIG = loadConfig();
      const abs = a.source.startsWith('mcp:') ? resolveFile(a.project, a.source) : path.resolve(a.source);
      const r = await addVersion(a.project, a.node, abs, { prompt: a.prompt || '', model: a.model || '', note: a.note || '', source: a.source });
      await appendEvent(a.project, { type: 'generated', node: a.node, summary: `收入 v${r.version}：${a.source}${a.note ? '（' + a.note + '）' : ''}`, file: r.file });
      return r;
    }
    case 'canvas_log': return await appendEvent(a.project, { type: a.type, summary: a.summary, node: a.node, detail: a.detail });
    case 'canvas_read_feedback': {
      const evs = (await readEvents(a.project, { since: a.since })).filter(e => e.actor === 'user');
      const p = await loadProject(a.project);
      return { userEvents: evs, rejected: p.nodes.filter(n => n.status === 'rejected').map(n => ({ id: n.id, title: n.title, notes: n.notes || '' })), withNotes: p.nodes.filter(n => n.notes).map(n => ({ id: n.id, title: n.title, status: n.status, notes: n.notes })) };
    }
    case 'canvas_events': return await readEvents(a.project, { node: a.node, limit: a.limit || 200 });
    default: throw err('未知工具：' + name, 404);
  }
}

async function handleRpc(msg, scope) {
  if (msg.id === undefined) return null; // 通知
  const ok = result => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize': return ok({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'filmstudio', version: '0.2.0' },
      instructions: `FilmStudio 本地画布。影视制作的每一步产出都写进画布：文本用 canvas_write_doc，生成类节点用 canvas_upsert_node + canvas_link 先连好引用，再 canvas_generate；审核与决策用 canvas_log。返修先查原节点 id，以 updateOnly:true 更新输入，canvas_generate 或 canvas_attach_file 写入原节点的新版本。每轮开始先 canvas_read_feedback。画布网页：http://localhost:${CONFIG.port}` });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: scope ? scope.tools : TOOLS });
    case 'tools/call': {
      try {
        const r = await (scope ? scope.call : callTool)(msg.params.name, msg.params.arguments);
        return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 1) }] });
      } catch (e) {
        return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
      }
    }
    default: return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } };
  }
}

const chatRuns = new Map();
const activeChats = new Map();
const chatFile = id => inProject(id, 'logs/chat-current.json');
async function currentChat(id) {
  if (activeChats.has(id)) return activeChats.get(id);
  try {
    const state = JSON.parse(await fsp.readFile(chatFile(id), 'utf8'));
    if (state.running) {
      state.running = false;
      state.lines.push({role:'status', content:'服务重启，本轮回复中断'});
      await storeChat(id,state);
    }
    return state;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const state = {id:require('node:crypto').randomUUID(),lines:[],running:false};
    await storeChat(id,state);
    return state;
  }
}
const storeChat = (id,state) => writeAtomic(chatFile(id),JSON.stringify(state));

// ---------- HTTP 路由 ----------
async function route(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  const seg = p.split('/').filter(Boolean);

  const agent = require('./agent');
  if (p === '/api/agent' || seg[0] === 'agent-mcp') {
    const host = req.headers.host;
    if (!['127.0.0.1:', 'localhost:'].some(prefix => host === prefix + CONFIG.port) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) return bad(res, 403, '仅支持本机画布');
  }
  if (p === '/api/canvas-focus' && req.method === 'GET') {
    const project=u.searchParams.get('project');
    await loadProject(project);
    const clients=focusClients.get(project) || new Set();
    focusClients.set(project,clients);
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
    res.write(': connected\n\n');
    clients.add(res);
    res.on('close',()=>{clients.delete(res);if(!clients.size)focusClients.delete(project);});
    return;
  }
  if (p === '/api/agent') {
    if (req.method === 'GET') {
      if (u.searchParams.has('conversation')) {
        const id=u.searchParams.get('conversation');await loadProject(id);
        const {id:sessionId,lines,running}=await withLock(id,()=>currentChat(id));
        return send(res,200,{id:sessionId,lines,running,runId:chatRuns.get(id)?.id});
      }
      if (u.searchParams.has('catalog')) return send(res,200,await require('./agent-local').catalog(u.searchParams.get('catalog'),u.searchParams.get('model') || ''));
      const local=await agent.discover();
      return send(res,200,{claude:!!local.claude,agents:Object.entries(agent.names).map(([id,name])=>({id,name,available:!!local[id]}))});
    }
    if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return bad(res, 415, '需要 JSON 请求');
    const body = JSON.parse(await readBody(req, 25 * 1024 * 1024));
    await loadProject(body.project);
    const pid=body.project;
    if(body.stop){
      const run=chatRuns.get(pid);
      if(!run || run.id!==body.runId || run.sessionId!==body.sessionId)return bad(res,409,'这次任务已结束');
      run.controller.abort();
      return send(res,200,{stopping:true});
    }
    const controller=new AbortController();
    if(body.documentEdit || (body.documentContext && (!body.sessionId || !req.headers.accept?.includes('application/x-ndjson'))))
      return bad(res,409,'请刷新页面后使用创作Agent当前会话');
    if (body.newConversation) {
      const state=await withLock(pid,async()=>{
        const old=await currentChat(pid);
        if(old.running || old.id!==body.sessionId)throw err('会话已更新，请刷新后重试',409);
        await fsp.rename(chatFile(pid),inProject(pid,'logs/chat-'+old.id+'.json'));
        return currentChat(pid);
      });
      return send(res,200,state);
    }
    let conversation;
    if(body.sessionId && req.headers.accept?.includes('application/x-ndjson')){
      conversation=await withLock(pid,async()=>{
        const state=await currentChat(pid);
        if(state.id!==body.sessionId || state.running || state.lines.length!==body.lineCount)
          throw err('会话已更新，请同步后重试',409);
        const last=body.messages?.at(-1);
        if(last?.role!=='user'||typeof last.content!=='string')throw err('缺少用户消息');
        state.lines.push({role:'user',content:last.content,parts:body.parts,
          pictures:(body.images||[]).map(i=>({name:i.name||'参考图',url:'data:'+i.mime+';base64,'+i.data}))});
        state.running=true;await storeChat(pid,state);activeChats.set(pid,state);
        chatRuns.set(pid,{id:require('node:crypto').randomUUID(),sessionId:state.id,controller});
        return state;
      });
    }
    const stream=req.headers.accept?.includes('application/x-ndjson');
    let tokens, focusRequested=false;
    const emit=event=>{
      if(event.type==='tool' && event.name==='canvas_focus_node') focusRequested=true;
      if(event.type==='tokenCount'){if(Number.isSafeInteger(event.tokens) && event.tokens>=0)tokens=event.tokens;return;}
      if(conversation){
        const lines=conversation.lines;
        if(event.type==='delta'){
          if(lines.at(-1)?.role!=='assistant')lines.push({role:'assistant',content:''});
          lines.at(-1).content+=event.text;
        }else if(event.type==='tool')lines.push({role:'status',tool:event.name,content:event.name});
        else if(event.type==='usage')lines.push({role:'status',usage:true,tokens:event.tokens});
        else if(event.type==='error')lines.push({role:'status',content:event.text});
      }
      if (stream && !res.destroyed) res.write(JSON.stringify(event)+'\n'); };
    if(conversation)res.setHeader('X-Agent-Run',chatRuns.get(pid).id);
    if (stream) {res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});res.flushHeaders();}
    if(!conversation)res.on('close',()=>controller.abort());
    try {
      const reply=await agent.chat(body,{project:body.project,tools:TOOLS,call:callTool,port:CONFIG.port,cwd:projectDir(body.project),
        conversation,emit,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(900000)])});
      const question=body.messages.at(-1).content;
      if (!body.documentContext && !focusRequested && /哪个节点|在哪[里儿]?|找一下.{0,8}节点|定位.{0,8}节点/.test(question)) {
        const ids=new Set(Array.from(String(reply).matchAll(/`([^`\n]+)`/g),match=>match[1]));
        const matches=(await loadProject(pid)).nodes.filter(node=>ids.has(node.id));
        if(matches.length===1 && focusClients.get(pid)?.size){
          await callTool('canvas_focus_node',{project:pid,node:matches[0].id});
          emit({type:'tool',name:'canvas_focus_node'});
        }
      }
      if (!stream) return send(res,200,{reply});
      if(tokens!==undefined)emit({type:'usage',tokens});
      emit({type:'done'});
    } catch(e) {
      if (!stream) throw e;
      if(conversation && controller.signal.aborted){
        conversation.lines.push({role:'status',content:'已停止'});emit({type:'done'});
      }else emit({type:'error',text:e.message});
    }
    if(conversation){await withLock(pid,async()=>{conversation.running=false;try{await storeChat(pid,conversation);}finally{activeChats.delete(pid);chatRuns.delete(pid);}});}
    return res.end();
  }
  const scope = seg[0] === 'agent-mcp' && agent.sessions.get(seg[1]);
  if (p === '/mcp' || scope) {
    if (req.method !== 'POST') return bad(res, 405, 'POST only');
    const msg = JSON.parse((await readBody(req)).toString());
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(item => handleRpc(item, scope)))).filter(Boolean) : await handleRpc(msg, scope);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    return send(res, 200, out);
  }
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(req, res, path.join(ROOT, 'app', 'index.html'));
  if (req.method === 'GET' && seg[0] === 'app') return serveFile(req, res, path.join(ROOT, 'app', path.basename(p)));
  if (seg[0] === 'files' && seg[1]) { CONFIG = loadConfig(); return serveFile(req, res, resolveFile(seg[1], seg.slice(2).join('/'))); }
  if (seg[0] !== 'api') return bad(res, 404, 'not found');

  if (p === '/api/video-capabilities' && req.method==='GET') return send(res,200,await videoCapabilities());
  if (p === '/api/config' && req.method === 'GET') { CONFIG = loadConfig(); return send(res, 200, { mcpUrl: CONFIG.mcpUrl, mcpWorkspaceSet: !!CONFIG.mcpWorkspace, projectsDir: PROJECTS() }); }
  if (p === '/api/projects' && req.method === 'GET') return send(res, 200, await listProjects());
  if (p === '/api/projects' && req.method === 'POST') {
    const { name } = JSON.parse((await readBody(req)).toString() || '{}');
    const id = await createProject(name);
    await appendEvent(id, { actor: 'user', type: 'note', summary: '在画布上新建工程' });
    return send(res, 200, { id });
  }

  const id = seg[2];
  if (seg[1] === 'projects' && id) {
    const pj = inProject(id, 'project.json');
    const sub = seg[3];
    if (!sub && req.method === 'DELETE') {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return bad(res, 403, '仅支持从本地画布删除工程');
      await withLock(id, async () => {
        const dir = projectDir(id);
        if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) throw err('工程不存在：' + id, 404);
        await loadProject(id);
        const trash = path.join(path.dirname(dir), '.trash');
        await fsp.mkdir(trash, { recursive: true });
        const batch = await fsp.mkdtemp(path.join(trash, 'deleted-'));
        await fsp.rename(dir, path.join(batch, id));
      });
      return send(res, 200, { ok: true });
    }
    if (!sub && req.method === 'GET') {
      const st = await fsp.stat(pj);
      return send(res, 200, { mtime: st.mtimeMs, project: await loadProject(id) });
    }
    if (!sub && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString());
      const r = await withLock(id, async () => {
        const old = await loadProject(id);
        const st = await fsp.stat(pj);
        if (body.baseMtime && Math.abs(st.mtimeMs - body.baseMtime) > 1) return { conflict: true, mtime: st.mtimeMs };
        const prior = new Map(old.nodes.map(n => [n.id, n.generatedLayout]));
        for (const n of body.project.nodes) n.generatedLayout = prior.get(n.id) || n.generatedLayout || geometry(n);
        const mtime = await saveProject(id, body.project);
        for (const ev of diffEvents(old, body.project)) await appendEvent(id, Object.assign({ actor: 'user' }, ev));
        return { mtime };
      });
      return r.conflict ? send(res, 409, { error: 'conflict', mtime: r.mtime }) : send(res, 200, r);
    }
    if (sub === 'analyze-cut' && req.method === 'POST') {
      const {clip,mode}=JSON.parse((await readBody(req,1024*1024)).toString());
      return send(res,200,await require('./cut-export').analyzeCut(clip,await loadProject(id),file=>resolveFile(id,file),mode));
    }
    if (sub === 'export-cut' && req.method === 'POST') {
      const {clips,output}=JSON.parse((await readBody(req)).toString());
      const name=await require('./cut-export').exportCut(clips,await loadProject(id),file=>resolveFile(id,file),inProject(id,'exports'),output);
      return send(res,200,{file:'exports/'+name});
    }
    if (sub === 'mtime') {
      const st = await fsp.stat(pj);
      const ev = await fsp.stat(inProject(id, 'events.jsonl')).catch(() => null);
      return send(res, 200, { mtime: st.mtimeMs, events: ev ? ev.mtimeMs : 0 });
    }
    if (sub === 'events' && req.method === 'GET') return send(res, 200, await readEvents(id, { node: u.searchParams.get('node') || undefined, limit: 500 }));
    if (sub === 'upload' && req.method === 'POST') {
      const name = path.basename(u.searchParams.get('name') || 'file').replace(/[^\w.\-一-龥]/g, '_');
      const data = await readBody(req);
      const rel = await withLock(id, async () => {
        await loadProject(id);
        let rel = 'assets/uploads/' + name, i = 1;
        while (fs.existsSync(inProject(id, rel))) rel = 'assets/uploads/' + name.replace(/(\.[^.]*)?$/, `-${i++}$1`);
        await writeAtomic(inProject(id, rel), data);
        await appendEvent(id, { actor: 'user', type: 'upload', summary: '上传 ' + rel, file: rel });
        return rel;
      });
      return send(res, 200, { file: rel });
    }
    if (sub === 'text') {
      const rel = u.searchParams.get('path');
      const abs = resolveFile(id, rel);
      if (req.method === 'GET') return send(res, 200, await fsp.readFile(abs, 'utf8'), 'text/plain; charset=utf-8');
      if (req.method === 'PUT') {
        if (rel.startsWith('mcp:')) throw err('不能改写 mymcp 工作区里的文件');
        const data = await readBody(req);
        await withLock(id, async () => {
          await loadProject(id);
          await writeAtomic(abs, data);
          await appendEvent(id, { actor: 'user', type: 'doc_edit', summary: '改写文档 ' + rel, file: rel });
        });
        return send(res, 200, { ok: true });
      }
    }
    if (sub === 'generate' && req.method === 'POST') {
      const { nodeId } = JSON.parse((await readBody(req)).toString());
      return send(res, 200, await generate(id, nodeId, 'user'));
    }
  }
  return bad(res, 404, 'not found');
}

const server = http.createServer((req, res) => {
  route(req, res).catch(e => { log(e); if (!res.headersSent) bad(res, Number.isInteger(e.code) ? e.code : 500, e.message); });
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') log(`端口 ${CONFIG.port} 已被占用（可能已有一个画布在运行）。${MCP_STDIO ? 'MCP 工具照常可用。' : ''}`);
  else log(e);
  if (!MCP_STDIO) process.exit(1);
});
server.listen(CONFIG.port, '127.0.0.1', () => {
  log(`FilmStudio 画布：http://localhost:${CONFIG.port}`);
  log(`工程目录：${PROJECTS()}`);
  log(`mymcp：${CONFIG.mcpUrl}${CONFIG.mcpWorkspace ? '' : '（mcpWorkspace 未设置，画布内生成不可用）'}`);
});

// ---------- stdio MCP（Claude 桌面版直接启动本程序） ----------
if (MCP_STDIO) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (_) { continue; }
      handleRpc(msg).then(out => { if (out) process.stdout.write(JSON.stringify(out) + '\n'); }).catch(e => log(e));
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
