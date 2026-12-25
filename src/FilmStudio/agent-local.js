'use strict';
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { stat, access, readdir } = require('node:fs/promises');
const { X_OK } = require('node:fs').constants;
const { homedir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

const names = { claude:'Claude Code', codex:'Codex', opencode:'OpenCode' };
async function discover() {
  const home = homedir();
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(home,'.local/bin'), path.join(home,'.opencode/bin'), '/opt/homebrew/bin','/usr/local/bin'];
  const agents = {};
  for (const name of Object.keys(names)) {
    const candidates = [process.env['FILMSTUDIO_' + name.toUpperCase() + '_BIN']];
    if (name === 'codex') {
      // launchd doesn't inherit the desktop app's PATH.
      candidates.push(process.env.CODEX_APP_RUNTIME_CLI_PATH);
      if (process.platform === 'darwin') {
        for (const root of ['/Applications', path.join(home, 'Applications')]) {
          candidates.push(path.join(root, 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'));
        }
      }
    }
    candidates.push(...dirs.filter(Boolean).map(d => path.join(d,name)));
    const bundle = {codex:['orca/agent-runtimes/codex','bin/codex'], opencode:['ai.opencode.desktop/cli','opencode-cli']}[name];
    if (bundle) {
      const root = path.join(home,'Library/Application Support',bundle[0]);
      const versions = await readdir(root).catch(() => []);
      versions.sort((a,b) => b.localeCompare(a,undefined,{numeric:true}));
      candidates.push(...versions.map(v => path.join(root,v,bundle[1])));
    }
    for (const file of candidates.filter(Boolean)) {
      try { await access(file,X_OK); if ((await stat(file)).isFile()) { agents[name]=file; break; } } catch {}
    }
  }
  return agents;
}

const { activity } = require('./agent-activity');
const { orderedContent } = require('./agent-content');

async function runLocal({file,mode,url,system,messages,tools,emit,signal,cwd,model,effort,images=[],parts,conversation,catalog=false}) {
  const prompt = JSON.stringify(messages);
  // Resuming a Codex thread can retain its original developer instructions.
  // Replay the visible chat on mode changes, without carrying over the old tools.
  const scope=mode==='codex' && conversation
    ? createHash('sha256').update(JSON.stringify([system,tools.map(t=>t.name).sort()])).digest('hex')
    : null;
  const prior=scope && conversation.codexScope===scope ? conversation.codexThread : null;
  const baseline=prior ? conversation.codexTotalTokens : 0;
  function input(formatImage,resumed=false,instructions=''){
    const inline=Array.isArray(parts) && parts.some(p=>Number.isInteger(p?.imageIndex)) && images.length;
    const previous=inline && !resumed && messages.length>1 ? JSON.stringify(messages.slice(0,-1))+'\n' : '';
    return orderedContent(resumed?messages.at(-1).content:prompt, images, parts, formatImage, instructions+previous);
  }
  const server = {type:'http',url};
  let args;
  if (mode === 'claude') {
    args = ['-p','--input-format','stream-json',...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),'--output-format','stream-json','--verbose','--include-partial-messages','--no-session-persistence','--tools','',
      ...(process.env.FILMSTUDIO_AGENT_USER_MCP === '1' ? [] : ['--strict-mcp-config']),
      '--mcp-config',JSON.stringify({mcpServers:{filmstudio:server}}),'--permission-mode','dontAsk',...(tools.length?['--allowedTools']:[]),
      ...tools.map(t=>'mcp__filmstudio__'+t.name),'--append-system-prompt',system];
  } else if (mode === 'codex') {
    args=['app-server','-c','mcp_servers.filmstudio.url='+JSON.stringify(url),'-c','mcp_servers.filmstudio.default_tools_approval_mode="approve"'];
  } else args=['acp'];
  signal.throwIfAborted();
  const child = spawn(file,args,{cwd,stdio:['pipe','pipe','pipe'],signal});
  const lines = createInterface({input:child.stdout});
  const waiting = new Map();
  let seq=0, reply='', finished=false, failure, stderr='';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',s=>{stderr=(stderr+s).slice(-1800);});
  child.stdin.on('error',()=>{});
  function write(msg) { child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n'); }
  function request(method,params) {
    if (failure) return Promise.reject(failure);
    const id=++seq;
    return new Promise((resolve,reject)=>{waiting.set(id,{resolve,reject});write({id,method,params});});
  }
  let complete, fail;
  const done=new Promise((resolve,reject)=>{complete=resolve;fail=reject;});
  done.catch(()=>{});
  function stop(e) {
    failure=e; fail(e);
    for (const p of waiting.values()) p.reject(e);
    waiting.clear();
  }
  function delta(s) { if (s) {reply+=s;emit({type:'delta',text:s});} }
  child.on('error',stop);
  child.on('close',()=>{if (!finished) stop(new Error(stderr.trim().split('\n').at(-1) || names[mode]+' 连接已关闭'));});
  lines.on('line',line=>{
    let m; try { m=JSON.parse(line); } catch { return; }
    const action=activity(m);
    if(action && !catalog)emit({type:'tool',name:action});
    if (mode==='claude') {
      if (m.type==='stream_event' && m.event?.delta?.type==='text_delta') delta(m.event.delta.text);
      if (m.type==='result') {
        const u=m.usage;
        if(Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u.output_tokens))
          emit({type:'tokenCount',tokens:u.input_tokens+u.output_tokens+(u.cache_creation_input_tokens||0)+(u.cache_read_input_tokens||0)});
        finished=true;
        if (m.is_error) stop(new Error(m.result || 'Claude Code 调用失败'));
        else {if (!reply) delta(m.result);complete();}
      }
      return;
    }
    const p=m.params || {};
    if (!m.method && waiting.has(m.id)) {
      const task=waiting.get(m.id); waiting.delete(m.id);
      if (m.error) task.reject(new Error(m.error.message)); else task.resolve(m.result);
    } else if (m.method==='item/agentMessage/delta') delta(p.delta);
    else if(m.method==='thread/tokenUsage/updated'){
      const total=p.tokenUsage?.total?.totalTokens;
      if(Number.isSafeInteger(total)){
        if(Number.isSafeInteger(baseline) && total>=baseline)emit({type:'tokenCount',tokens:total-baseline});
        if(conversation)conversation.codexTotalTokens=total;
      }
    }
    else if (m.method==='turn/completed') {
      finished=true;
      if (p.turn.status==='completed') complete(); else stop(new Error(p.turn.error?.message || p.turn.status));
    } else if (m.method==='session/update' && p.update?.sessionUpdate==='agent_message_chunk' && p.update.content?.type==='text') delta(p.update.content.text);
    else if (m.method && m.id!=null) {
      if (m.method==='session/request_permission') {
        const permission=p.toolCall?._meta || {};
        const canvasTool=JSON.stringify([p.toolCall?.title,permission]).includes('filmstudio');
        const choice=canvasTool && p.options.find(o=>o.kind==='allow_once');
        write({id:m.id,result:{outcome:choice?{outcome:'selected',optionId:choice.optionId}:{outcome:'cancelled'}}});
      } else write({id:m.id,error:{code:-32601,message:'Unsupported client request'}});
    }
  });
  try {
    if (mode==='claude') child.stdin.end(JSON.stringify({type:'user',message:{role:'user',content:input(i=>({type:'image',source:{type:'base64',media_type:i.mime,data:i.data}}))}})+'\n');
    else if (mode==='codex') {
      await request('initialize',{clientInfo:{name:'filmstudio',version:'1.0'},capabilities:{}});
      write({method:'initialized'});
      if (catalog) {
        const {data}=await request('model/list',{});
        return {efforts:data.find(m=>m.isDefault)?.supportedReasoningEfforts.map(e=>e.reasoningEffort) || [],models:data.filter(m=>!m.hidden).map(m=>({id:m.model,name:m.displayName,efforts:m.supportedReasoningEfforts.map(e=>e.reasoningEffort)}))};
      }
      const options={cwd,...(model?{model}:{}),sandbox:'read-only',approvalPolicy:'never',developerInstructions:system};
      const {thread}=prior
        ? await request('thread/resume',{...options,threadId:prior})
        : await request('thread/start',{...options,ephemeral:!conversation});
      if(conversation){
        conversation.codexThread=thread.id;
        conversation.codexScope=scope;
        if(!prior)conversation.codexTotalTokens=0;
      }
      await request('turn/start',{threadId:thread.id,...(effort?{effort}:{}),input:input(i=>({type:'image',url:'data:'+i.mime+';base64,'+i.data}),!!prior)});
    } else {
      await request('initialize',{protocolVersion:1,clientCapabilities:{}});
      const session=await request('session/new',{cwd,mcpServers:catalog?[]:[{name:'filmstudio',type:'http',url,headers:[]}]});
      const {sessionId}=session;
      let options=session.configOptions || [];
      if (model) ({configOptions:options}=await request('session/set_config_option',{sessionId,configId:'model',value:model}));
      const reasoning=options.find(o=>o.category==='thought_level' || /effort|reasoning|variant|think/i.test(o.id));
      if (catalog) {
        const models=options.find(o=>o.category==='model')?.options || [];
        return {models:models.flatMap(o=>o.options || [o]).map(o=>({id:o.value,name:o.name})),efforts:reasoning?.options.map(o=>o.value) || []};
      }
      if (effort) {
        if (!reasoning) throw new Error('此 OpenCode 模型未提供思考强度设置');
        await request('session/set_config_option',{sessionId,configId:reasoning.id,value:effort});
      }
      const result=await request('session/prompt',{sessionId,prompt:input(i=>({type:'image',mimeType:i.mime,data:i.data}),false,system+'\n')});
      if(Number.isSafeInteger(result.usage?.totalTokens))emit({type:'tokenCount',tokens:result.usage.totalTokens});
      if (result.stopReason!=='end_turn') throw new Error('OpenCode: '+result.stopReason);
      finished=true;complete();
    }
    await done;
    if (!reply) throw new Error(names[mode]+' 未返回正文');
    return reply;
  } finally { finished=true; lines.close();child.kill(); }
}
async function catalog(mode,model) {
  if (mode==='claude') return {efforts:['low','medium','high'],models:['sonnet','opus','haiku'].map(id=>({id,name:id[0].toUpperCase()+id.slice(1),efforts:id==='haiku'?[]:['low','medium','high',...(id==='opus'?['xhigh','max']:[])]}))};
  const file=(await discover())[mode];
  if (!file || !['codex','opencode'].includes(mode)) throw new Error('未检测到智能体');
  return runLocal({file,mode,model,catalog:true,messages:[],tools:[],cwd:__dirname,signal:AbortSignal.timeout(20000)});
}
module.exports={names,discover,runLocal,catalog};
