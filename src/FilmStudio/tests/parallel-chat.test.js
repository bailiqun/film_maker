const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {Readable}=require('node:stream');

test('同工程并发修改，独立停止、保存并恢复会话',{timeout:5000},async t=>{
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'studio-chat-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'projects','demo');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify({id:'demo',name:'测试',nodes:[]}));
  const filename=require.resolve('../server'),local=require('node:module').createRequire(filename);
  const init=require('node:vm').compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn route;',['require','__dirname']);
  const jobs=new Map();
  const agent={chat:async(body,{signal,emit})=>{
    await new Promise((resolve,reject)=>{
      jobs.set(body.sessionId,resolve);
      signal.addEventListener('abort',()=>reject(new Error('停止')));
    });
    emit({type:'delta',text:'完成'+body.messages[0].content});
    return '完成';
  }};
  const start=()=>init(name=>name==='http'?{createServer:()=>({on(){},listen(){}})}:name==='./agent'?agent:local(name),root);
  let route=start();
  async function request(body,sid){
    const req=Readable.from(body?[Buffer.from(JSON.stringify({project:'demo',...body}))]:[]);
    Object.assign(req,{method:body?'POST':'GET',url:'/api/agent'+(body?'':'?conversation=demo'+(sid?'&session='+sid:'')),
      headers:{host:'127.0.0.1:5178','content-type':'application/json',accept:'application/x-ndjson'}});
    let result;
    await route(req,{flushHeaders(){},setHeader(){},writeHead(code){assert.equal(code,200)},write(){},end(data){if(data)result=JSON.parse(data)}});
    return result;
  }
  const run=(sessionId,content)=>request({sessionId,lineCount:0,messages:[{role:'user',content}]});
  const a=await request(),first=run(a.id,'甲');
  for(let i=0;i<100 && !jobs.has(a.id);i++)await new Promise(r=>setTimeout(r,5)); if(!jobs.has(a.id))await first;
  const b=await request({newConversation:true,sessionId:a.id}),second=run(b.id,'乙');
  for(let i=0;i<100 && !jobs.has(b.id);i++)await new Promise(r=>setTimeout(r,5)); if(!jobs.has(b.id))await second;
  assert.equal((await request()).tasks.filter(t=>t.running).length,2);
  await assert.rejects(run(a.id,'重复'),/会话已更新/);
  const {runId}=await request(null,a.id);
  await request({stop:true,sessionId:a.id,runId});
  await first;
  assert.equal((await request()).running,true);
  jobs.get(b.id)();await second;
  route=start();
  assert.deepEqual((await request(null,a.id)).lines.map(l=>l.content),['甲','已停止']);
  assert.deepEqual((await request()).lines.map(l=>l.content),['乙','完成乙']);
});

test('任务标题保留跨截断位置的节点引用，并兼容旧摘要',()=>{
  const server=fs.readFileSync(require.resolve('../server'),'utf8');
  const chatLabel=require('node:vm').runInNewContext('('+server.match(/function chatLabel\(state\)[\s\S]*?\n}/)[0]+')');
  const script=fs.readFileSync(path.join(__dirname,'../app/agent.js'),'utf8');
  const parts=require('node:vm').runInNewContext('('+script.match(/function taskTitleParts\(raw\)[\s\S]*?\n  }/)[0]+')',{
    byId:id=>id==='ep4-v10'?{kind:'video',title:'结了，咱再谈'}:null
  });
  const content='请'.repeat(36)+'{{结了，咱再谈|ep4-v10}} 老板扫码';
  const {title}=chatLabel({lines:[{role:'user',content}]});
  assert.equal(parts(title)[1].kind,'video');
  assert.equal(parts('{{结了，咱再谈|ep4-v')[0].label,'结了，咱再谈');
  assert.equal(parts('〔图片1〕')[0].kind,'image');
  assert.equal(parts('普通任务')[0],'普通任务');
});
