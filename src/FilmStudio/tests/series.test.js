'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {createStore, fileHash, group} = require('../series');
const layout = require('../app/canvas-layout');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'filmstudio-series-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file = (id,rel='project.json')=>path.join(root,id,rel);
  const read = id=>JSON.parse(fs.readFileSync(file(id),'utf8'));
  const write = p=>{
    fs.mkdirSync(path.dirname(file(p.id)),{recursive:true});
    fs.writeFileSync(file(p.id),JSON.stringify(p));
  };
  const change = (id,fn)=>{
    const p=read(id);
    fn(p);
    write(p);
  };
  const node = (project,id)=>read(project).nodes.find(n=>n.id===id);
  write({id:'archive',name:'多集原工程',nodes:[
    group('cast','人物 · 主角'),
    {id:'script',kind:'text',title:'第一集剧本',text:'第一集正文'},
    {id:'lead',kind:'image',title:'主角',parentGroup:'cast',file:'lead-v2.png',status:'review',
      refs:[{id:'script'}],gen:{prompt:'曾经的提示词'},versions:[{v:1,file:'lead-v1.png'},{v:2,file:'lead-v2.png'}]},
    {id:'voice',kind:'audio',title:'试音',parentGroup:'cast',file:'voice.mp3'},
    {id:'preview',kind:'video',title:'试镜',file:'preview.mp4'},
    {id:'alias',kind:'image',title:'镜头引用',file:'lead-v2.png',sourceId:'lead'}
  ]});
  for (const name of ['lead-v2.png','voice.mp3','preview.mp4']) fs.writeFileSync(file('archive',name),'test '+name);
  const store=createStore(root);
  assert.equal(store.init('demo','测试剧'),'demo-library');
  return {store,file,read,write,change,node};
}

test('publish and create copy only active media, with an independently pinned local file', t=>{
  const {store,file,read,node}=fixture(t);
  const archive=read('archive');
  assert.equal(store.publish('demo','archive',['lead','voice','preview']).added,3);
  const lib=node('demo-library','lead');
  assert.deepEqual(lib.origin,{project:'archive',id:'lead',version:2,sha256:fileHash(file('archive','lead-v2.png'))});
  assert.deepEqual(lib.refs,[]);
  assert.equal(lib.versions.length,1);
  assert.equal(lib.gen,undefined);
  assert.equal(node('demo-library','script'),undefined);
  assert.equal(store.create('demo',2,'初遇',['lead','voice','voice']).added,2);
  assert.equal(store.create('demo',3,'再会',['lead']).added,1);
  const ep=read('demo-ep02');
  assert.deepEqual(ep.series,{id:'demo',role:'episode',episode:2,library:'demo-library'});
  assert.equal(layout.needsRepair(ep.nodes),false);
  assert.equal(ep.nodes.filter(n=>n.kind==='group').length,1);
  const second=node('demo-ep02','lead');
  assert.deepEqual(second.sharedAsset,{id:'lead',library:'demo-library',sha256:lib.origin.sha256,version:1});
  assert.equal(node('demo-ep02','preview'),undefined);
  assert.equal(node('demo-ep03','voice'),undefined);
  assert.deepEqual(store.check('demo-ep02').warnings,[]);
  assert.equal(store.check('demo-ep03').shared,1);
  fs.writeFileSync(file('demo-ep02',second.file),'改动本集图像');
  assert.throws(()=>store.check('demo-ep02'),/锁定版本/);
  assert.equal(fileHash(file('demo-library',lib.file)),lib.origin.sha256);
  assert.equal(fileHash(file('demo-ep03',node('demo-ep03','lead').file)),lib.origin.sha256);
  assert.deepEqual(read('archive'),archive);
});

test('adding is idempotent, rejects collisions and retains the approved version on library changes', t=>{
  const {store,file,read,change,node}=fixture(t);
  store.publish('demo','archive',['lead','voice']);
  store.create('demo',1,'第一集');
  assert.equal(store.check('demo-ep01').shared,0);
  assert.equal(store.add('demo-ep01',['lead']).added,1);
  const before=read('demo-ep01');
  assert.equal(store.add('demo-ep01',['lead']).added,0);
  assert.deepEqual(read('demo-ep01'),before);
  const next='next.png';
  fs.writeFileSync(file('demo-library',next),'新版本');
  change('demo-library',p=>{
    const n=p.nodes.find(x=>x.id==='lead');
    n.file=next;
    n.versions.push({v:2,file:next});
  });
  assert.equal(store.check('demo-ep01').warnings.length,1);
  assert.throws(()=>store.add('demo-ep01',['voice','lead']),/冲突/);
  assert.deepEqual(read('demo-ep01'),before);
  assert.equal(store.create('demo',2,'第二集',['lead']).added,1);
  assert.equal(node('demo-ep02','lead').sharedAsset.version,2);
  assert.equal(store.check('demo-ep02').warnings.length,0);
  assert.throws(()=>store.create('demo',2,'重复'),/已存在/);
  assert.throws(()=>store.init('demo','重复'),/已存在/);
  assert.throws(()=>store.create('demo',0,'重复'),/正整数/);
});

test('a short character note is pinned with the selected asset and stays out of unrelated shots', t=>{
  const {store,change}=fixture(t);
  store.publish('demo','archive',['lead','voice']);
  change('demo-library',p=>p.nodes.find(n=>n.id==='lead').continuity='年轻人自己解决生意上的事');
  store.create('demo',2,'相识',['lead','voice']);
  change('demo-library',p=>p.nodes.find(n=>n.id==='lead').continuity='后续设定');
  assert.equal(store.context('demo-ep02',['lead']).assets[0].continuity,'年轻人自己解决生意上的事');
  assert.doesNotMatch(JSON.stringify(store.context('demo-ep02',['voice'])),/年轻人|后续设定/);
});

test('group context restricts output to this group and its current references', t=>{
  const {store,file,change}=fixture(t);
  store.publish('demo','archive',['lead','voice','preview']);
  store.create('demo',2,'同行',['lead','voice','preview']);
  fs.writeFileSync(file('demo-ep02','draft.md'),'当前剧本');
  change('demo-ep02',p=>p.nodes.push(
    group('act','第一幕'),
    {...group('scene','第二场'),parentGroup:'act'},
    {kind:'text',id:'sceneText',title:'镜头文本',text:'场内对白',parentGroup:'scene'},
    {kind:'text',id:'script',title:'剧本',text:'旧的剧本',file:'draft.md'},
    {kind:'image',id:'ref',title:'局部引用',sourceId:'lead',parentGroup:'scene'},
    {kind:'video',id:'shot',parentGroup:'scene',title:'本场',refs:[{id:'ref'},{id:'voice'}],
      gen:{prompt:'{{image:ref}} {{audio:voice}} 详细提示词'}},
    {kind:'text',id:'other',title:'其他场次',text:'其他对白'}
  ));
  assert.equal(store.check('demo-ep02').shared,3);
  const brief=store.context('demo-ep02');
  assert.deepEqual(brief.nodes.map(n=>n.id),['script']);
  assert.equal(brief.nodes[0].text,undefined);
  const act=store.context('demo-ep02',['act']);
  assert.deepEqual(act.assets.map(n=>n.id),['lead','voice']);
  assert.equal(act.nodes.find(n=>n.id==='sceneText').text,'场内对白');
  assert.doesNotMatch(JSON.stringify(act),/详细提示词|其他对白|剧本|versions|preview/);
  assert.equal(store.context('demo-ep02',['script']).nodes[0].text,'当前剧本');
  assert.throws(()=>store.context('demo-ep02',['absent']),/本集没有节点/);
  assert.throws(()=>store.context('archive'),/分集或共享库/);
});

test('opening a series returns a bounded handoff and selected shots include local references only', t=>{
  const {store,change,file}=fixture(t);
  store.create('demo',2,'途中');
  fs.writeFileSync(file('demo-ep02','handoff.md'),'钥匙在陶子手里。'+'字'.repeat(1000));
  change('demo-ep02',p=>p.nodes.push(
    {kind:'text',id:'brief',title:'第二集 · 本集概要',file:'handoff.md'},
    {kind:'image',id:'reverse',title:'巷口倒车',file:'reverse.png'},
    {kind:'audio',id:'extra',title:'备用录音',file:'extra.wav'},
    group('part','巷口'),
    {kind:'image',id:'angle',title:'倒车',parentGroup:'part',sourceId:'reverse'},
    {kind:'video',id:'cut',title:'巷口',parentGroup:'part',file:'cut.mp4',refs:[{id:'angle'}]}
  ));
  const summary=store.context('demo-ep02');
  assert.equal(summary.nodes[0].text.length,800);
  assert.match(summary.nodes[0].text,/钥匙在陶子手里/);
  assert.equal(summary.assets.length,0);
  const shot=store.context('demo-ep02',['part']);
  assert.deepEqual(shot.nodes.map(n=>n.id),['part','cut']);
  assert.deepEqual(shot.assets.map(n=>n.id),['reverse']);
  assert.doesNotMatch(JSON.stringify(shot),/备用录音|钥匙在/);
});

test('check reports missing bindings, circular groups, bad source links and missing media', t=>{
  const {store,read,write,file,node}=fixture(t);
  store.publish('demo','archive',['lead']);
  store.create('demo',2,'同行',['lead']);
  const good=read('demo-ep02');
  for (const [bad,reason] of [
    [{kind:'video',id:'bad',refs:[{id:'outside'}]},/未绑定/],
    [{kind:'video',id:'bad',refs:[],gen:{prompt:'{{image:lead}}'}},/提示词/],
    [{kind:'audio',id:'bad',sourceId:'lead'},/相同类型/],
    [{kind:'group',id:'bad',parentGroup:'bad'},/循环引用/],
    [{kind:'group',id:'lead'},/不能重复/]
  ]) {
    write({...good,nodes:[...good.nodes,bad]});
    assert.throws(()=>store.check('demo-ep02'),reason);
  }
  write(good);
  fs.unlinkSync(file('demo-ep02',node('demo-ep02','lead').file));
  assert.throws(()=>store.check('demo-ep02'),/ENOENT/);
});

test('refuses paths outside the project, aliases and cross-series writes before any import', t=>{
  const {store,read,file,change}=fixture(t);
  const original=read('demo-library');
  assert.throws(()=>store.init('../demo','坏路径'),/无效/);
  assert.throws(()=>store.publish('demo','archive',['lead','alias']),/源节点/);
  assert.throws(()=>store.publish('demo','archive',['script']),/源节点/);
  assert.deepEqual(read('demo-library'),original);
  assert.equal(fs.existsSync(file('demo-library','assets')),false);
  assert.throws(()=>store.add('archive',['lead']),/单集/);
  store.init('other','其他剧');
  store.create('other',1,'第一集');
  assert.throws(()=>store.publish('demo','other-ep01',['lead']),/跨系列/);
  change('archive',p=>p.nodes.find(n=>n.id==='lead').file='../other-ep01/project.json');
  assert.throws(()=>store.publish('demo','archive',['lead']),/工程内/);
  fs.symlinkSync(file('other-ep01'),file('archive','outside.png'));
  change('archive',p=>p.nodes.find(n=>n.id==='lead').file='outside.png');
  assert.throws(()=>store.publish('demo','archive',['lead']),/符号链接/);
  assert.deepEqual(read('demo-library'),original);
});
