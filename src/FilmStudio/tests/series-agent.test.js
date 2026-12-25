'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {compileFunction} = require('node:vm');
const {createRequire} = require('node:module');
const {Readable} = require('node:stream');
const {chat} = require('../agent');

const series = {id:'demo', role:'episode', episode:2, library:'demo-library'};
async function run(t, scope, actions) {
  const turns = [];
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    turns.push(JSON.parse(options.body));
    const delta = turns.length===1 ? {tool_calls:actions.map(([name,args],index)=>({
      index,id:String(index),function:{name,arguments:JSON.stringify(args)}
    }))} : {content:'完成'};
    return new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n');
  });
  const body={mode:'byok',key:'dummy',model:'fixture',messages:[{role:'user',content:'查角色'}],
    series:{...series,library:'client-supplied'}};
  if (scope.send) await scope.send(body);
  else await chat(body, {
    project:'demo-ep02',tools:[{name:'canvas_get_project'}],emit(){},
    signal:new AbortController().signal,...scope
  });
  return {system:turns[0].messages[0].content,names:turns[0].tools.map(t=>t.function.name),
    results:turns[1].messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content))};
}

test('episode tools stay on the current project and only search named shared media on demand',async t=>{
  const loadProject = t.mock.fn(async id=>({id,series:{id:'demo',role:'library'},nodes:[
    {id:'he',title:'贺川',file:'he.png',kind:'image',versions:[{v:2,file:'he.png'}],text:'不带入历史'},
    {id:'tao',title:'陶子',file:'tao.png',kind:'image'},
    {id:'text',title:'贺川剧本',file:'draft.md',kind:'text'}
  ]}));
  const call = t.mock.fn((_,args)=>args);
  const {system,names,results} = await run(t,{series,loadProject,call},[
    ['canvas_get_project',{project:'demo-ep01'}],
    ['canvas_search_shared',{query:'贺川',project:'demo-ep03',library:'other'}],
    ['canvas_search_shared',{query:'  '}]
  ]);
  assert.match(system,/demo 第 2 集/);
  assert.doesNotMatch(system,/client-supplied|demo-ep01|陶子/);
  assert.deepEqual(names,['canvas_get_project','canvas_episode_context','canvas_search_shared']);
  assert.deepEqual(results[0],{project:'demo-ep02'});
  assert.deepEqual(results[1],[{id:'he',title:'贺川',kind:'image',file:'he.png',version:2}]);
  assert.match(results[2].error,/关键词/);
  assert.equal(call.mock.callCount(),1);
  assert.deepEqual(loadProject.mock.calls.map(c=>c.arguments),[['demo-library']]);
});

test('episode overview and selected shots use current local text and only matching assets',async t=>{
  const root=fs.mkdtempSync(path.join(tmpdir(),'filmstudio-agent-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id='demo-ep02', cwd=path.join(root,id);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd,'scene.md'),'现场新对白');
  fs.writeFileSync(path.join(cwd,'project.json'),JSON.stringify({id,series,nodes:[
    {id:'script',kind:'text',title:'剧本',text:'全文'},
    {id:'he',kind:'image',title:'贺川',sharedAsset:{version:1}},
    {id:'other',kind:'image',title:'无关角色',sharedAsset:{version:1}},
    {id:'act',kind:'group',title:'第一幕'},
    {id:'scene',kind:'group',title:'卖车',parentGroup:'act'},
    {id:'line',kind:'text',title:'对白',file:'scene.md',text:'旧对白',parentGroup:'scene'},
    {id:'shot',kind:'video',title:'镜头',parentGroup:'scene',refs:[{id:'he'}],gen:{prompt:'完整提示词'}},
    {id:'outside',kind:'text',title:'其他组',text:'其他文字',parentGroup:'act'}
  ]}));
  const {system,results:[brief,scene,shot,unknown,invalid]} = await run(t,{series,cwd},[
    ['canvas_episode_context',{}],
    ['canvas_episode_context',{ids:['scene'],project:'demo-ep01'}],
    ['canvas_episode_context',{ids:['shot']}],
    ['canvas_episode_context',{ids:['absent']}],
    ['canvas_episode_context',{ids:'act'}]
  ]);
  assert.match(system,/canvas_episode_context.*本集概要/);
  assert.match(system,/## 分集工程/);
  assert.equal(brief.id,id);
  assert.deepEqual(brief.nodes.map(n=>n.id),['script']);
  assert.deepEqual(brief.groups.map(n=>n.id),['act']);
  assert.doesNotMatch(JSON.stringify(brief),/全文|现场新对白|完整提示词/);
  assert.equal(scene.nodes.find(n=>n.id==='line').text,'现场新对白');
  assert.deepEqual(scene.assets.map(n=>n.id),['he']);
  assert.doesNotMatch(JSON.stringify(scene),/旧对白|其他文字|无关角色|完整提示词/);
  assert.deepEqual(shot.nodes.map(n=>n.id),['shot']);
  assert.deepEqual(shot.assets.map(n=>n.id),['he']);
  assert.match(unknown.error,/本集没有节点/);
  assert.match(invalid.error,/数组/);
});

test('ordinary projects ignore client-supplied episode metadata',async t=>{
  const loadProject=t.mock.fn(),importShared=t.mock.fn();
  const {system,names,results} = await run(t,{loadProject,importShared},[
    ['canvas_search_shared',{query:'he'}],['canvas_episode_context',{}],['canvas_import_shared',{ids:['he']}]
  ]);
  assert.doesNotMatch(system,/client-supplied|canvas_search_shared|canvas_episode_context|canvas_import_shared|## 分集工程/);
  assert.match(system,/## 分镜画布/);
  assert.deepEqual(names,['canvas_get_project']);
  assert.match(results[0].error,/不支持/);
  assert.match(results[1].error,/不支持/);
  assert.match(results[2].error,/不支持/);
  assert.equal(loadProject.mock.callCount(),0);
  assert.equal(importShared.mock.callCount(),0);
});

test('shared search rejects libraries belonging to other series',async t=>{
  const loadProject = async id=>({id,series:{id:'other',role:'library'},nodes:[]});
  const {results} = await run(t,{series,loadProject},[['canvas_search_shared',{query:'he'}]]);
  assert.match(results[0].error,/未找到本剧/);
});

test('shared import accepts only explicit asset IDs, never project or library overrides',async t=>{
  const importShared=t.mock.fn(ids=>({ids}));
  const bad=[{}, {ids:[]}, {ids:'he'}, {ids:['*']}, {ids:['../he']}, {ids:['tao'],project:'demo-ep01'},
    {ids:['he'],library:'other-library'}];
  const {results}=await run(t,{series,importShared},[...bad,{ids:['he','he']}].map(args=>['canvas_import_shared',args]));
  for(const result of results.slice(0,-1)) assert.match(result.error,/仅接受/);
  assert.deepEqual(importShared.mock.calls.map(c=>c.arguments),[[['he']]]);
});

test('library chat and document previews cannot import assets',async t=>{
  const importShared=t.mock.fn();
  const {results,names}=await run(t,{series:{...series,role:'library'},importShared},[['canvas_import_shared',{ids:['he']}]]);
  assert.ok(!names.includes('canvas_import_shared'));
  assert.match(results[0].error,/不支持/);
  t.mock.restoreAll();
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    const payload=JSON.parse(options.body);
    assert.equal(payload.tools,undefined);
    assert.doesNotMatch(payload.messages[0].content,/canvas_import_shared/);
    const delta={tool_calls:[{index:0,id:'1',function:{name:'canvas_import_shared',arguments:'{"ids":["he"]}'}}]};
    return new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n');
  });
  await assert.rejects(chat({mode:'byok',key:'dummy',model:'fixture',messages:[{role:'user',content:'改对白'}],
    documentContext:{text:'这一集'}},{series,project:'demo-ep02',importShared,tools:[],emit(){},signal:new AbortController().signal}),
    /不能执行画布操作/);
  assert.equal(importShared.mock.callCount(),0);
});

test('server imports through the active episode lock, reports changes once and keeps pinned versions',async t=>{
  const root=fs.mkdtempSync(path.join(tmpdir(),'filmstudio-import-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'projects'),id='demo-ep02',lib='demo-library';
  const file=(project,rel='project.json')=>path.join(dir,project,rel);
  const read=project=>JSON.parse(fs.readFileSync(file(project),'utf8'));
  const store=require('../series').createStore(dir);
  store.init('demo','测试剧');
  const library=read(lib);
  for(const asset of ['he','tao','voice']){
    fs.writeFileSync(file(lib,asset+'.png'),asset);
    library.nodes.push({id:asset,kind:'image',title:asset,file:asset+'.png'});
  }
  fs.writeFileSync(file(lib),JSON.stringify(library));
  store.create('demo',1,'起初',['he']);
  store.create('demo',2,'遇见',['he']);
  const old=read('demo-ep01'),pin=read(id).nodes.find(n=>n.id==='he');
  fs.writeFileSync(file(lib,'he.png'),'改版');
  fs.utimesSync(file(id),new Date(0),new Date(0));

  // Use real HTTP handlers and project storage without opening a port.
  const filename=require.resolve('../server'),localRequire=createRequire(filename);
  const http={createServer:()=>({on(){},listen(){}})};
  const init=compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn {route,withLock,importSharedAssets,callTool};',
    ['require','__dirname'],{filename});
  const server=init(name=>/^(node:)?http$/.test(name)?http:localRequire(name),root);
  async function request(url,body){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{url,method:body?'POST':'GET',headers:{host:'127.0.0.1:5178','content-type':'application/json'}});
    let result;
    await server.route(req,{on(){},writeHead(code){assert.equal(code,200)},end(data){result=JSON.parse(data)}});
    return result;
  }
  const base='/api/projects/'+id;
  const initial=await request(base+'/mtime');
  await assert.rejects(server.callTool('canvas_import_shared',{project:id,ids:['tao']}),/未知工具/);
  await assert.rejects(server.importSharedAssets(id,{...series,id:'other'},['tao']),/已变化/);
  let release;
  const blocker=server.withLock(id,()=>new Promise(resolve=>{release=resolve}));
  await Promise.resolve();
  const pending=server.importSharedAssets(id,series,['voice','he']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(read(id).nodes.some(n=>n.id==='voice'),false);
  release();
  await blocker;
  await assert.rejects(pending,/冲突/);
  const {system,names,results}=await run(t,{send:body=>request('/api/agent',{...body,project:id})},[
    ['canvas_search_shared',{query:'tao'}],
    ['canvas_import_shared',{ids:['tao']}],
    ['canvas_import_shared',{ids:['tao']}],
    ['canvas_import_shared',{ids:['voice','he']}],
    ['canvas_episode_context',{ids:['tao']}]
  ]);
  assert.ok(names.includes('canvas_import_shared'));
  assert.match(system,/canvas_import_shared/);
  assert.equal(results[0][0].id,'tao');
  assert.equal(results[1].added,1);
  assert.equal(results[2].added,0);
  assert.match(results[3].error,/冲突/);
  assert.deepEqual(results[4].assets,results[1].assets);
  const status=await request(base+'/mtime'),canvas=await request(base),events=await request(base+'/events');
  assert.ok(status.mtime!==initial.mtime && status.events!==initial.events);
  assert.equal(status.mtime,canvas.mtime);
  assert.deepEqual(events.map(e=>[e.type,e.node,e.library]),[['node_created','tao',lib]]);
  const current=canvas.project.nodes;
  assert.equal(current.some(n=>n.id==='voice'),false);
  assert.deepEqual(current.find(n=>n.id==='he').sharedAsset,pin.sharedAsset);
  assert.equal(fs.readFileSync(file(id,pin.file),'utf8'),'he');
  assert.equal(fs.readFileSync(file(id,current.find(n=>n.id==='tao').file),'utf8'),'tao');
  assert.deepEqual(read('demo-ep01'),old);
  assert.deepEqual(read(lib),library);
});
