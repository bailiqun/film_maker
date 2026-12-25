'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {Readable}=require('node:stream');
const {create}=require('../document-tools');
const group=(id,parentGroup,layoutRow)=>({id,parentGroup,layoutRow,kind:'group',layout:'storyboard'});
const project={id:'demo',name:'测试',nodes:[
  group('board',null,0),group('act2','board',2),group('act1','board',1),
  group('b','act2',1),group('a','act1',1),
  {id:'shot2',title:'第二场',kind:'video',parentGroup:'b'},
  {id:'shot1',kind:'video',parentGroup:'a',file:'v2.mp4',gen:{prompt:'其他版本',promptFile:'v1.mp4'},
    versions:[{v:2,file:'v2.mp4',prompt:'陶子接过欠条'}]},
  {id:'text1',kind:'text',parentGroup:'a',text:'上一场正文'}]};
const context={节点ID:'shot2',linkedDrafts:[],类型:'prompt',选区:'她拿走白纸',上文:'前',下文:'后',patchProtocol:1};
test('跨幕读取前一场版本和正文，限制查询及写入范围',async()=>{
  const call=create({context,loadProject:async()=>project,signal:new AbortController().signal});
  const prev=await call('scene_context',{offset:-1});
  assert.equal(prev.scene.id,'a');
  assert.equal(prev.nodes[0].prompt,'陶子接过欠条');
  assert.equal(prev.nodes[1].text,'上一场正文');
  assert.equal((await call('scene_node',{id:'shot2'})).prompt,'前她拿走白纸后');
  assert.equal((await call('scene_node',{query:'第二场'}))[0].id,'shot2');
  await assert.rejects(call('scene_node',{project:'other',id:'shot2'}));
  await assert.rejects(call('document_patch',{before:'欠条',after:'订货单'}));
  await assert.rejects(call('document_patch',{id:'shot1',before:'她',after:'陶子'}));
});

test('实际 MCP 路由按会话收发，编辑器回执决定工具结果', {timeout:4000},async t=>{
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'studio-doc-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'projects','demo');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify(project));
  const vm=require('node:vm'),filename=require.resolve('../server'),local=require('node:module').createRequire(filename);
  function init(file,overrides,dir,tail=''){
    const source=fs.readFileSync(file,'utf8')+tail;
    return vm.compileFunction(source,['require','__dirname','module'])(key=>overrides[key]||local(key),dir,{});
  }
  const events=[],responses=[];
  const agent=init(require.resolve('../agent'),{'./agent-local':{
    names:{codex:'Codex'},discover:async()=>({codex:'mock'}),async runLocal({url,tools,emit,messages}){
      assert.match(messages.at(-1).content,/陶子接过欠条/);
      const rpc=(name,args)=>request(new URL(url).pathname,{id:1,method:'tools/call',params:{name,arguments:args}});
      responses.push(tools.map(t=>t.name));
      responses.push(await rpc('scene_context',{offset:-1}));
      responses.push(await rpc('canvas_generate',{}));
      responses.push(await rpc('document_patch',{before:'她',after:'陶子'}));
      responses.push(await rpc('document_patch',{before:'白纸',after:'欠条'}));
      responses.push(await rpc('document_patch',{nodeId:'shot1',before:'欠条',after:'收据'}));
      emit({type:'delta',text:'完成'});return '完成';
    }
  }},path.dirname(filename),'\nreturn module.exports;');
  const route=init(filename,{http:{createServer:()=>({on(){},listen(){}})},'./agent':agent},root,'\nreturn route;');
  let runId,sessionId;
  async function request(url,body){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{url,method:body?'POST':'GET',headers:{host:'127.0.0.1:5178','content-type':'application/json',accept:'application/x-ndjson'}});
    let result;
    const res=new (require('node:events').EventEmitter)();
    await route(req,Object.assign(res,{setHeader(k,v){if(k==='X-Agent-Run')runId=v;},flushHeaders(){},
      writeHead(code){assert.equal(code,200)},end(data){if(data)result=JSON.parse(data)},
      write(data){
        const event=JSON.parse(data);events.push(event);
        if(event.type==='documentPatch')void request('/api/agent',{project:'demo',sessionId,runId,patchAck:event.id,reason:'目标文字已改动',applied:['她','欠条'].includes(event.patch.原文)});
      }}));
    return result;
  }
  sessionId=(await request('/api/agent?conversation=demo')).id;
  await request('/api/agent',{project:'demo',sessionId,lineCount:0,mode:'codex',documentContext:context,messages:[{role:'user',content:'根据上一幕修改'}]});
  assert.deepEqual(responses[0],['scene_context','scene_node','document_patch']);
  assert.match(responses[1].result.content[0].text,/陶子接过欠条/);
  assert.equal(responses[2].result.isError,true);
  assert.equal(JSON.parse(responses[3].result.content[0].text).applied,true);
  assert.equal(responses[4].result.isError,true);
  assert.match(responses[4].result.content[0].text,/目标文字已改动/);
  assert.equal(events.filter(e=>e.type==='documentPatch').length,3);
  assert.deepEqual(events.filter(e=>e.type==='nodeEdit').map(e=>e.line.nodeEdit.nodeId),['shot2','shot1']);
  const saved=await request('/api/agent?conversation=demo');
  assert.ok(saved.lines.some(l=>l.content?.includes('跳过 1 处：目标文字已改动')));
  assert.deepEqual(saved.lines.filter(l=>l.nodeEdit).map(l=>l.nodeEdit.nodeId),['shot2','shot1']);
  assert.equal(events.at(-1).type,'done');
});

test('联动先读后改，跟随当前版本与上轮草稿，拒绝别名、搜索结果和旧客户端',async()=>{
  const patches=[];
  const opts={context:{...context,linkedDrafts:[{nodeId:'shot1',file:'v2.mp4',field:'prompt',before:'陶子接过欠条',after:'陶子退回欠条'}]},
    loadProject:async()=>({nodes:[...project.nodes,{kind:'text',id:'alias',sourceId:'text1',text:'上一场正文'}]}),
    signal:new AbortController().signal,applyPatch:p=>patches.push(p)};
  const call=create(opts);
  const change={nodeId:'shot1',before:'退回',after:'递出'};
  await call('scene_node',{query:'shot1'});
  await assert.rejects(call('document_patch',change));
  assert.equal((await call('scene_context',{offset:-1})).nodes[0].prompt,'陶子退回欠条');
  await call('document_patch',change);
  await call('document_patch',{nodeId:'text1',before:'上一场',after:'前场'});
  assert.deepEqual(patches.map(p=>[p.nodeId,p.field,p.file]),[['shot1','prompt','v2.mp4'],['text1','text','']]);
  await call('scene_node',{id:'alias'});
  await assert.rejects(call('document_patch',{nodeId:'alias',before:'正文',after:'剧本'}));
  const legacy=create({...opts,context:{...context,linkedDrafts:undefined}});
  await legacy('scene_context',{offset:-1});
  await assert.rejects(legacy('document_patch',change));
});
