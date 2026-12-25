'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const clipboard = require('../app/canvas-clipboard');
const {spending} = require('../app/media-versions');

const capture = (nodes, ...ids) => clipboard.capture('source', nodes, ids);
function paste(snapshot, options = {}) {
  let i = 0;
  return clipboard.materialize(snapshot, {
    pid:'dest', nodes:[], parentGroup:undefined, files:{},
    uid:prefix => prefix + '-copy-' + ++i, ...options
  });
}

test('another tab can locate a selection without receiving script content or file paths from the clipboard', () => {
  const nodes = [{id:'片头',kind:'text',text:'private text'},{id:'shot:1',kind:'image',file:'private.jpg'}];
  const snapshot = clipboard.capture('跨画布-demo',nodes,['片头','shot:1']);
  const token = clipboard.key(snapshot);
  assert.doesNotMatch(decodeURIComponent(token),/private/);
  const otherTab = clipboard.locator(token);
  assert.deepEqual(clipboard.capture(otherTab.pid,nodes,otherTab.ids),snapshot);
  assert.equal(clipboard.locator(token.replace(/:.+$/,':invalid')),null);
  assert.equal(clipboard.locator(clipboard.key({...snapshot,pid:'../outside'})),null);
  assert.throws(()=>clipboard.capture(otherTab.pid,nodes.slice(1),otherTab.ids),/重新复制/);
});

test('same-project duplicates keep existing references and files without duplicating their dependencies', () => {
  const nodes = [
    {id:'photo', kind:'image', file:'assets/photo.png'},
    {id:'shot', kind:'video', file:'assets/1.mp4', refs:[{id:'photo',role:'首帧'}],
      gen:{prompt:'从 {{image:photo}} 推近'}, versions:[{v:1,file:'assets/1.mp4'}]}
  ];
  const snapshot = capture(nodes, 'shot');
  const result = paste(snapshot, {pid:'source', nodes});
  assert.equal(result.nodes.length, 1);
  const [copy] = result.nodes;
  assert.notEqual(copy.id, 'shot');
  assert.deepEqual(result.ids, [copy.id]);
  assert.deepEqual(copy.refs, nodes[1].refs);
  assert.equal(copy.gen.prompt, nodes[1].gen.prompt);
  assert.equal(copy.file, nodes[1].file);
  assert.deepEqual(copy.versions, nodes[1].versions);
});

test('copy each distinct media file once and preserve selected take, prompt draft and billing history', () => {
  const shot = {id:'shot',kind:'video',file:'剪辑/复审.mp4',lastVersionNumber:3,
    gen:{prompt:'保留改稿',promptFile:'剪辑/复审.mp4'},
    versions:[
      {v:1,file:'mcp:raw.mp4',reference_file:'assets/旁白.wav',taskId:'t1',platformDeduction:'18.14'},
      {v:2,file:'剪辑/复审.mp4',localEdit:true}
    ],
    removedVideoCharges:[{v:3,taskId:'t2',platformDeduction:'1.00'}]};
  const files = {'剪辑/复审.mp4':'copies/edit.mp4','mcp:raw.mp4':'copies/raw.mp4','assets/旁白.wav':'copies/ref.wav'};
  const snapshot = capture([shot], 'shot');
  const original = structuredClone(snapshot);
  assert.deepEqual(clipboard.files(snapshot).sort(), Object.keys(files).sort());
  const [copy] = paste(snapshot, {files}).nodes;
  assert.equal(copy.file, 'copies/edit.mp4');
  assert.equal(copy.gen.promptFile, copy.file);
  assert.equal(copy.gen.prompt, '保留改稿');
  assert.deepEqual(copy.versions.map(v=>v.file), ['copies/raw.mp4', copy.file]);
  assert.equal(copy.versions[0].reference_file, 'copies/ref.wav');
  assert.equal(copy.versions[0].taskId, 't1');
  assert.equal(copy.lastVersionNumber, 3);
  assert.deepEqual(spending(copy), {total:1914,missing:0});
  copy.versions[0].v = 99;
  assert.deepEqual(snapshot, original);
  assert.equal(shot.versions[0].v, 1);
});

test('a single alias copies the actual asset independently of later changes to the source', () => {
  const asset = {id:'asset',kind:'image',file:'original.png'};
  const snapshot = capture([asset,{id:'alias',kind:'image',sourceId:'asset'}], 'alias');
  asset.file = 'new.png';
  assert.deepEqual(clipboard.files(snapshot), ['original.png']);
  const {nodes,ids} = paste(snapshot, {files:{'original.png':'dest/copy.png'}});
  assert.equal(nodes.length, 1);
  assert.deepEqual(ids, [nodes[0].id]);
  assert.ok(!nodes[0].sourceId);
  assert.equal(nodes[0].file, 'dest/copy.png');
});

test('nested groups and multi-selection keep relative links, aliases and version references under fresh IDs', () => {
  const nodes = [
    {id:'image',kind:'image',parentGroup:'inner',file:'a.png'},
    {id:'alias',kind:'image',parentGroup:'outer',sourceId:'image'},
    {id:'inner',kind:'group',parentGroup:'outer'},
    {id:'outer',kind:'group'},
    {id:'video',kind:'video',refs:[{id:'image',role:'首帧'}],gen:{prompt:'{{image:image}}'},
      versions:[{v:1,file:'a.mp4',prompt:'前 {{image:image}} 后',refs:['image'],refsSent:['image']}]}
  ];
  const before = structuredClone(nodes);
  const snapshot = capture(nodes,'outer','video');
  const {nodes:copies,ids} = paste(snapshot, {nodes:structuredClone(nodes),files:{'a.png':'b.png','a.mp4':'b.mp4'}});
  assert.equal(copies.length, 5);
  assert.equal(new Set([...nodes,...copies].map(n=>n.id)).size, 10);
  const image = copies.find(n=>n.file==='b.png');
  const alias = copies.find(n=>n.sourceId);
  const video = copies.find(n=>n.kind==='video');
  const inner = copies.find(n=>n.id===image.parentGroup);
  const outer = copies.find(n=>n.id===inner.parentGroup);
  assert.deepEqual(new Set(ids), new Set([outer.id,video.id]));
  assert.equal(alias.sourceId, image.id);
  assert.equal(alias.parentGroup, outer.id);
  assert.deepEqual(video.refs, [{id:image.id,role:'首帧'}]);
  const token = '{{image:'+image.id+'}}';
  assert.equal(video.gen.prompt, token);
  assert.equal(video.versions[0].prompt, '前 '+token+' 后');
  assert.deepEqual(video.versions[0].refs, [image.id]);
  assert.deepEqual(video.versions[0].refsSent, [image.id]);
  assert.deepEqual(nodes, before);
});

test('carry mentioned assets but never bind unrelated same-ID nodes in another project', () => {
  const snapshot = capture([
    {id:'voice',kind:'audio',file:'voice.wav'},
    {id:'script',kind:'text',file:'doc.md'},
    {id:'shot',kind:'video',refs:[{id:'voice',role:'音色'},{id:'script',role:'剧本'}],
      gen:{prompt:'{{audio:voice}} 再读一遍 {{audio:voice}}'}}
  ], 'shot');
  const target = [{id:'voice',kind:'audio'},{id:'script',kind:'text'}];
  assert.deepEqual(clipboard.files(snapshot), ['voice.wav']);
  const {nodes,ids} = paste(snapshot, {nodes:target,files:{'voice.wav':'copies/voice.wav'}});
  const shot = nodes.find(n=>n.kind==='video'), voice = nodes.find(n=>n.kind==='audio');
  assert.equal(nodes.length, 2);
  assert.deepEqual(ids, [shot.id]);
  assert.notEqual(voice.id, 'voice');
  assert.equal(voice.file, 'copies/voice.wav');
  assert.deepEqual(shot.refs, [{id:voice.id,role:'音色'}]);
  assert.equal(shot.gen.prompt, '{{audio:'+voice.id+'}} 再读一遍 {{audio:'+voice.id+'}}');
});

test('an incomplete file transfer cannot create a copy linked to a source path', () => {
  const snapshot = capture([{id:'doc',kind:'text',file:'script.md',
    versions:[{v:1,file:'first.md'},{v:2,file:'script.md'}]}], 'doc');
  const nodes = [];
  assert.throws(()=>paste(snapshot,{nodes,files:{'script.md':'dest/script.md'}}));
  assert.deepEqual(nodes, []);
});

test('skip ID collisions on repeat paste and respect the destination group', () => {
  const snapshot = capture([
    {id:'old-group',kind:'group'},
    {id:'notes',kind:'text',parentGroup:'old-group',text:'正文'}
  ], 'notes');
  const nodes = [{id:'old-group',kind:'group'},{id:'here',kind:'group'},{id:'n-copy-1',kind:'image'}];
  for (let i=0; i<2; i++) {
    const [copy] = paste(snapshot,{nodes,parentGroup:'here'}).nodes;
    assert.ok(!nodes.some(n=>n.id===copy.id));
    assert.equal(copy.parentGroup, 'here');
    assert.equal(copy.text, '正文');
    nodes.push(copy);
  }
});
