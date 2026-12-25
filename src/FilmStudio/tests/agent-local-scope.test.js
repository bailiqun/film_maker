const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {runLocal}=require('../agent-local');

test('画布与编辑器共享对话，只有相同指令和工具的 Codex 线程可以续用',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'studio-scope-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const file=path.join(cwd,'mock-codex');
  fs.writeFileSync(file,`#!/usr/bin/env node
const send=m=>console.log(JSON.stringify(m));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {method,id,params}=JSON.parse(line);
  if(id==null)return;
  require('fs').appendFileSync('calls',line+'\\n');
  send({id,result:{thread:{id:params.threadId||'new-'+process.pid}}});
  if(method==='turn/start'){
    send({method:'item/agentMessage/delta',params:{delta:'完成'}});
    send({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{totalTokens:params.input[0].text==='修改吧'?180:100}}}});
    send({method:'turn/completed',params:{turn:{status:'completed'}}});
  }
});`,{mode:0o700});
  const conversation={codexThread:'legacy',codexTotalTokens:900};
  const messages=[{role:'assistant',content:'上次的建议'},{role:'user',content:'修改吧'}];
  const tokens=[];
  async function run(system,name){
    await runLocal({mode:'codex',file,cwd,conversation,system,messages,tools:[{name}],url:'http://localhost/mock',
      signal:AbortSignal.timeout(5000),emit:e=>{if(e.type==='tokenCount')tokens.push(e.tokens);}});
  }
  await run('画布','canvas_get_project');
  await run('编辑器','document_patch');
  const editor=conversation.codexThread;
  await run('编辑器','document_patch');
  await run('画布','canvas_get_project');
  const calls=fs.readFileSync(path.join(cwd,'calls'),'utf8').trim().split('\n').map(JSON.parse);
  const threads=calls.filter(c=>c.method.startsWith('thread/'));
  assert.deepEqual(threads.map(c=>c.method),['thread/start','thread/start','thread/resume','thread/start']);
  assert.equal(threads[2].params.threadId,editor);
  assert.deepEqual(calls.filter(c=>c.method==='turn/start').map(c=>c.params.input[0].text),
    [JSON.stringify(messages),JSON.stringify(messages),'修改吧',JSON.stringify(messages)]);
  assert.deepEqual(tokens,[100,100,80,100]);
});
