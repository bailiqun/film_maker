'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { compileFunction } = require('node:vm');

// Exercise the real storage, MCP upsert and HTTP routes without opening a port.
async function fixture(t, nodes) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-canvas-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const id = 'test-canvas';
  const dir = path.join(root, 'projects', id);
  const file = path.join(dir, 'project.json');
  await fs.mkdir(dir, {recursive:true});
  await fs.writeFile(file, JSON.stringify({id, schema:1, name:'测试', nodes}));

  const filename = require.resolve('../server');
  const localRequire = createRequire(filename);
  const http = {createServer: () => ({on() {}, listen() {}})};
  const source = await fs.readFile(filename, 'utf8');
  const init = compileFunction(source + '\nreturn {loadProject, upsertNode, route};', ['require', '__dirname'], {filename});
  const server = init(name => /^(node:)?http$/.test(name) ? http : localRequire(name), root);
  async function request(method, body) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, {url:'/api/projects/' + id, method, headers:{}});
    let status, result;
    await server.route(req, {
      writeHead(code) { status = code; },
      end(data) { result = JSON.parse(data); }
    });
    assert.equal(status, 200, result?.error);
    return result;
  }
  return {
    load: () => server.loadProject(id),
    disk: async () => JSON.parse(await fs.readFile(file, 'utf8')),
    overwrite: project => fs.writeFile(file, JSON.stringify(project)),
    upsert: (node, group) => server.upsertNode(id, node, group),
    get: () => request('GET'),
    put: ({project, mtime}) => request('PUT', {project, baseMtime:mtime})
  };
}

const group = (id, title) => ({id, title, kind:'group', layout:'rows'});
const doc = (id, layoutRow) => ({id, title:id, kind:'text', parentGroup:'story', layoutRow});
const byId = project => Object.fromEntries(project.nodes.map(n => [n.id, n]));
const before = (a, b) => a.y < b.y || (a.y === b.y && a.x < b.x);

test('load repairs missing coordinates, null bounds and empty generated anchors from imported JSON', async t => {
  const studio = await fixture(t, [
    {...group('cast', '人物与场景'), x:null, y:null, w:280, h:null, generatedLayout:{}},
    {...group('story', '故事与筹备'), generatedLayout:{}},
    {...doc('plan', 2), x:null, y:null, generatedLayout:{}},
    doc('script', 0), doc('shots', 1)
  ]);
  const project = await studio.load();
  for (const n of project.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), n.id);
    assert.deepEqual([n.generatedLayout.x, n.generatedLayout.y], [n.x, n.y]);
    if (n.kind === 'group') assert.ok(n.w > 0 && n.h > 0, n.id);
  }
  const {story, cast, script, shots, plan} = byId(project);
  assert.ok(story.x + story.w < cast.x);
  assert.ok(before(script, shots) && before(shots, plan));
  assert.deepEqual((await studio.get()).project.nodes, project.nodes);
});

test('external JSON edits with stale coordinates reflow on read without writing over the file', async t => {
  const studio = await fixture(t, [group('story', '故事'), doc('a', 1)]);
  await studio.upsert(doc('b', 2));
  const imported = await studio.disk();
  const {a, b} = byId(imported);
  assert.ok(before(a, b));
  b.layoutRow = 0;
  await studio.overwrite(imported);
  const loaded = byId((await studio.get()).project);
  assert.ok(before(loaded.b, loaded.a));
  assert.deepEqual(await studio.disk(), imported);
});

test('MCP upsert reflows siblings on creation, row changes, reparenting and growth', async t => {
  const studio = await fixture(t, []);
  await studio.upsert(group('cast', '人物与场景'));
  await studio.upsert(group('story', '故事与筹备'));
  await studio.upsert(doc('b', 2));
  await studio.upsert(doc('a', 1));
  let nodes = byId(await studio.disk());
  assert.ok(before(nodes.a, nodes.b));
  await studio.upsert({id:'b', layoutRow:0});
  nodes = byId(await studio.disk());
  assert.ok(before(nodes.b, nodes.a));
  const moved = await studio.upsert({id:'b'}, 'cast');
  nodes = byId(await studio.disk());
  assert.equal(nodes.b.parentGroup, 'cast');
  assert.ok(nodes.b.x > nodes.cast.x && nodes.b.y > nodes.cast.y);
  assert.equal(moved.x, nodes.b.x);
  const initial = nodes.story;
  for (let i = 2; i <= 7; i++) await studio.upsert(doc('doc' + i, i));
  const {story, cast, b, doc7} = byId(await studio.disk());
  assert.ok(story.w > initial.w || story.h > initial.h);
  assert.ok(doc7.y < story.y + story.h && story.x + story.w < cast.x);
  assert.ok(b.x > cast.x && b.x < cast.x + cast.w);
});

test('PUT applies structural edits, and repeated GETs preserve an explicit drag', async t => {
  const studio = await fixture(t, [group('story', '故事'), doc('later', 2)]);
  const initial = await studio.get();
  initial.project.nodes.push({...doc('first', 1), x:500, y:500});
  await studio.put(initial);
  const saved = await studio.get();
  const {first, later} = byId(saved.project);
  assert.ok(before(first, later));
  first.x += 7;
  first.y += 5;
  await studio.put(saved);
  for (const project of [await studio.disk(), (await studio.get()).project, (await studio.get()).project]) {
    const n = byId(project).first;
    assert.deepEqual([n.x, n.y], [first.x, first.y]);
  }
});
