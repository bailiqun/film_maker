'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chat,sessions}=require('../agent');

test('document edits omit canvas tools and reject unsolicited tool calls',async t=>{
  const body={mode:'byok',model:'test',key:'dummy',documentContext:{选区:'雨声停了'},messages:[{role:'user',content:'场景定在秋天'},{role:'assistant',content:'好'},{role:'user',content:'改写选区'}]};
  let delta={content:'雨停了。'};
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    const payload=JSON.parse(options.body);
    assert.equal(payload.tools,undefined);
    assert.match(payload.messages[0].content,/FilmStudio/);
    assert.equal(payload.messages.length,4);
    assert.equal(payload.messages[1].content,'场景定在秋天');
    assert.match(payload.messages[3].content,/雨声停了/);
    return new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n');
  });
  const call=t.mock.fn();
  const context={project:'fixture',tools:[{name:'canvas_write_doc'}],call,signal:new AbortController().signal,emit:()=>{}};
  assert.equal(await chat(body,context),'雨停了。');
  assert.equal(body.messages.at(-1).content,'改写选区');
  delta={tool_calls:[{index:0,id:'test',function:{name:'canvas_write_doc',arguments:'{}'}}]};
  await assert.rejects(chat(body,context),/不能执行画布操作/);
  assert.equal(call.mock.callCount(),0);
  assert.equal(sessions.size,0);
});

test('校对改稿按原文位置整体应用，保留素材，拒绝错位或重叠',()=>{
  const source=require('node:fs').readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const change=require('node:vm').runInNewContext(source+'\ndocumentChanges');
  const text='镜头1：甲进门。{{image:m}}镜头2：乙出门。';
  const result=change(text,[{原文:'乙出门',改为:'乙关门'},{原文:'甲进门',改为:'甲推门进来'}]);
  assert.equal(result.value,'镜头1：甲推门进来。{{image:m}}镜头2：乙关门。');
  assert.deepEqual(Array.from(result.changes,r=>result.value.slice(r.start,r.end)),['推门进来','关']);
  for(const 原文 of ['镜头','不存在','{{image:m}}'])assert.throws(()=>change(text,[{原文,改为:'新'}]));
  assert.throws(()=>change(text,[{原文:'甲进门',改为:'甲走'},{原文:'进门',改为:'走'}]));
});

test('未引用段落的追问携带当前节点和实时正文，旧回复不能覆盖新输入',()=>{
  const source=require('node:fs').readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  let bridge,notice;
  const mount=require('node:vm').runInNewContext(source+'\nmountDocumentAI',{
    window:{addEventListener(){},creationAgent:{dock(_,value){bridge=value;}}},
    document:{addEventListener(){}},MutationObserver:class{observe(){}},S:{pid:'ep04'},toast:s=>notice=s
  });
  const blocks=['第一段\n','第二段'];
  mount({panel:{classList:{add(){}},querySelector(){},addEventListener(){},isConnected:true},
    article:{parentElement:{addEventListener(){}},addEventListener(){}},
    bar:{insertAdjacentHTML(){},lastElementChild:{setAttribute(){}}},blocks,pid:'ep04',nodeId:'G05',field:'prompt',
    kind:'video',title:'这单我没接',context:()=>({版本:2}),apply(){assert.fail('不应覆盖')}}).toggle();
  const edit=bridge.request([]);
  assert.equal(edit.data.节点ID,'G05');
  assert.equal(edit.data.工程ID,'ep04');
  assert.equal(edit.data.版本,2);
  assert.equal(edit.data.选区,blocks.join(''));
  edit.commit('仅讨论');
  blocks[1]='正在编辑';
  edit.commit('【改稿】\n[{"原文":"第二段","改为":"新段落"}]');
  assert.match(notice,/未覆盖/);
  assert.equal(bridge.request([]).data.选区,'第一段\n正在编辑');
});

test('逐处改稿在对象闭合时立即应用，截断和旧版全文不覆盖正文',()=>{
  const source=require('node:fs').readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const groups=[],blocks=['老板开门。贺川回头。'];
  let bridge;
  const mount=require('node:vm').runInNewContext(source+'\nmountDocumentAI',{
    window:{creationAgent:{dock(_,b){bridge=b;}}},CSS:{highlights:new Map()},
    document:{addEventListener(){}},MutationObserver:class{observe(){}},S:{pid:'ep04'},toast(){}
  });
  const article={querySelectorAll:()=>[],addEventListener(){},parentElement:{addEventListener(){},getBoundingClientRect:()=>({})},children:[{childNodes:[]}]};
  mount({panel:{classList:{add(){}},querySelector(){},addEventListener(){},isConnected:true},
    article,bar:{insertAdjacentHTML(){},lastElementChild:{setAttribute(){}}},blocks,pid:'ep04',nodeId:'G05',field:'prompt',
    kind:'video',title:'这单我没接',apply(at,length,to,group){
      groups.push(group);blocks[0]=blocks[0].slice(0,at)+to+blocks[0].slice(at+length);
    }}).toggle();
  const turn=bridge.request([]);
  const first='【改稿】\n'+JSON.stringify({原文:'开门',改为:'拉开卷帘门'});
  for(let i=1;i<first.length;i++)turn.progress(first.slice(0,i));
  assert.equal(blocks[0],'老板开门。贺川回头。');
  turn.progress(first);
  assert.equal(blocks[0],'老板拉开卷帘门。贺川回头。');
  const second=first+'\n'+JSON.stringify({原文:'回头',改为:'说"好}"'});
  turn.progress(second.slice(0,-1));
  assert.equal(turn.count,1);
  turn.progress(second);
  assert.equal(blocks[0],'老板拉开卷帘门。贺川说"好}"。');
  turn.commit(second+'\n{"原文":"老板"');
  assert.equal(turn.count,2);
  assert.equal(groups[0],groups[1]);
  bridge.request([]).commit('【改稿】\n【情节描述】改写全文');
  assert.equal(groups.length,2);

  blocks[0]='老板放下笔。冯姐走来。西北普通话，纸响。';
  const live=bridge.request([]);
  blocks[0]=blocks[0].replace('西北','');
  assert.ok(live.patch({原文:'老板放下笔',改为:'老板抬头笑了'}));
  assert.equal(live.patch({原文:'西北普通话',改为:'方言'}),false);
  assert.match(live.reason,/未覆盖手动编辑/);
  assert.ok(live.patch({原文:'纸响',改为:'脚步声'}));
  assert.ok(live.patch({原文:'冯姐走来',改为:'冯姐走到柜台前'}));
  assert.equal(blocks[0],'老板抬头笑了。冯姐走到柜台前。普通话，脚步声。');
  const ambiguous=bridge.request([]);
  blocks[0]+='脚步声';
  assert.equal(ambiguous.patch({原文:'脚步声',改为:'风声'}),false);
  assert.match(ambiguous.reason,/重复/);
});

test('跨节点局部替换使用本轮原始坐标，整轮撤销重做，版本冲突不写入',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const html=fs.readFileSync(require.resolve('../app/index.html'),'utf8');
  const js=fs.readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const target={kind:'video',id:'v9',file:'a.mp4',prompt:'老板收钱，陶子退欠条。'};
  const past=[],future=[];
  const ctx={past,future,main:{scrollTop:380,scrollLeft:0},blocks:['第十场'],pid:'demo',S:{pid:'demo'},n:{id:'v10'},panel:{},article:{},bar:{},
    byId:()=>target,displayPrompt:n=>n.prompt,historyState(){},rebuild(){ctx.main.scrollTop=0;},editing:null,field:'prompt',
    originalFile:'',mountDocumentAI:opts=>opts};
  const api=vm.runInNewContext(js.slice(js.indexOf('function documentChanges('))+'\n'+html.slice(html.indexOf('  function historyStep('),html.indexOf("  panel.addEventListener('keydown',e=>",html.indexOf('  function historyStep(')))+
    html.slice(html.indexOf('  let linked=new Map();'),html.indexOf('  const ruler=box.querySelector',html.indexOf('  let linked=new Map();')))+
    '\n({patch:assistant.applyLinked,historyStep,drafts:()=>assistant.context().linkedDrafts})',ctx);
  const base={nodeId:'v9',field:'prompt',file:target.file,source:target.prompt};
  const group={};
  api.patch({...base,原文:'收钱',改为:'确认三万元到账'},group);
  api.patch({...base,原文:'退欠条',改为:'退回欠条',duration:15},group);
  assert.equal(api.drafts()[0].duration,15);
  assert.equal(api.drafts()[0].after,'老板确认三万元到账，陶子退回欠条。');
  assert.equal(past.length,1);
  api.historyStep(false);
  assert.equal(ctx.main.scrollTop,380);
  assert.equal(api.drafts().length,0);
  api.historyStep(true);
  assert.equal(api.drafts().length,1);
  target.file='b.mp4';
  assert.throws(()=>api.patch({...base,原文:'老板',改为:'贺川'},group),/已变化/);
  assert.equal(target.prompt,base.source);
});

test('文稿右击覆盖选区边缘、无选区与无法引用的编辑文本，剪切不依赖引用',async()=>{
  const source=require('node:fs').readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const blocks=['甲乙甲乙'],node={nodeType:3,data:blocks[0]};
  const section={childNodes:[node],dataset:{},contains:n=>n===node,focus(){focused=true;}};
  const range={commonAncestorContainer:node,startContainer:node,endContainer:node,startOffset:2,endOffset:4,
    intersectsNode:()=>true,getClientRects:()=>[{left:12,right:30,top:10,bottom:25}],toString:()=>node.data.slice(2)};
  const selection={rangeCount:1,getRangeAt:()=>range};
  const main=new EventTarget(),article={parentElement:main,children:[section],contains:n=>n===node,isConnected:true,addEventListener(){}};
  let menu,focused=false,clip,command;
  const document={
    addEventListener(){},execCommand(cmd){command=cmd;return true;},
    createElement(){return {style:{},children:[],append(el){this.children.push(el);},remove(){menu=null;}};}
  };
  const ctx={document,window:{addEventListener(){}},MutationObserver:class{},getSelection:()=>selection,
    AbortController,promptLength:s=>s.length,toast(){},navigator:{clipboard:{writeText:async text=>{clip=text;}}}};
  const mount=require('node:vm').runInNewContext(source+'\nmountDocumentAI',ctx);
  const edits=[];
  mount({article,blocks,field:'text',nodeId:'n',bar:{insertAdjacentHTML(){}},
    panel:{addEventListener(){},append(el){menu=el;},getBoundingClientRect:()=>({})},
    apply:(at,length,value)=>edits.push([at,length,value])});
  main.closest=()=>section.isContentEditable?section:null;
  function open(){
    const event=new Event('contextmenu',{cancelable:true});
    Object.assign(event,{clientX:33,clientY:14});
    main.dispatchEvent(event);
    assert.equal(event.defaultPrevented,true);
    return Object.fromEntries(menu.children.map(b=>[b.textContent,b.onclick]));
  }
  const preview=open();
  assert.deepEqual(Object.keys(preview),['添加引用','复制','剪切']);
  await preview.剪切();
  assert.equal(clip,'甲乙');
  assert.deepEqual(edits,[[2,2,'']]);
  assert.equal(focused,true);
  ctx.navigator.clipboard.writeText=async()=>{throw Error('denied');};
  await open().剪切();
  assert.equal(edits.length,1);
  ctx.navigator.clipboard.writeText=async()=>{blocks[0]='其他正文';};
  await open().剪切();
  assert.equal(edits.length,1);
  section.isContentEditable=true;
  const editing=open();
  assert.equal(editing.添加引用,undefined);
  editing.剪切();
  assert.equal(command,'cut');
  selection.rangeCount=0;
  assert.deepEqual(Object.keys(open()),['粘贴','全选']);
});

test('Ctrl/⌘ S 写入当前草稿，连续保存不失焦，失败不误报成功',async()=>{
  const html=require('node:fs').readFileSync(require.resolve('../app/index.html'),'utf8');
  const vm=require('node:vm');
  const notices=[],writes=[],history=[],box={};
  const n={id:'n',file:'剧本.md'},S={pid:'p',texts:{}};
  let draft='第一稿',fail=false;
  const ctx={n,S,pid:'p',originalFile:n.file,original:'初稿',field:'text',prompt:false,saving:false,
    editing:{oninput(){ctx.blocks[0]=draft;},blur(){assert.fail('主动保存不应失焦');}},
    blocks:['初稿'],linked:new Map(),byId:()=>n,article:{},box,TEXT_EXT:/\.md$/,
    api:async(url,opts)=>{if(fail)throw Error('写入被拒绝');writes.push(opts.body);},
    toast:s=>notices.push(s),finishViewEdit(){},recordEdit:e=>history.push(e),renderNode(){},
    side:{classList:{contains:()=>false}},$:()=>box};
  const save=vm.runInNewContext(html.slice(html.indexOf('  let pendingSave=null;'),html.indexOf("  panel.querySelector('.doc-history-open')"))+'\n()=>finish(true)',ctx);
  const start=html.indexOf("if ((e.metaKey||e.ctrlKey) && k==='s')");
  const keydown=vm.runInNewContext("(e=>{const k=e.key.toLowerCase();"+html.slice(start,html.indexOf("  if (e.key==='Escape')",start))+"})",ctx);
  let pending;
  box.saveDocument=()=>{pending=save();};
  function press(modifier){
    let prevented=false;
    keydown({key:'s',[modifier]:true,preventDefault(){prevented=true;}});
    assert.ok(prevented);
  }
  press('ctrlKey');const first=pending;draft='第二稿';press('metaKey');await first;
  assert.deepEqual(writes,['第一稿','第二稿']);
  assert.deepEqual(history.map(e=>e.before),['初稿','第一稿']);
  assert.equal(notices.at(-1),'已保存');
  draft='第三稿';fail=true;await save();
  assert.match(notices.at(-1),/写入失败/);
  assert.equal(ctx.original,'第二稿');
  fail=false;await save();await save();
  assert.deepEqual(writes,['第一稿','第二稿','第三稿']);
  assert.equal(S.texts[n.file],'第三稿');
});

test('提示词可新增真实图片且保护原引用、参数首尾帧和音频',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const html=fs.readFileSync(require.resolve('../app/index.html'),'utf8');
  const js=fs.readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const n={id:'shot',kind:'video',refs:[{id:'voice'}],gen:{prompt:'楼道',params:{reference_images:['first','last']}}};
  const nodes={shot:n,voice:{kind:'audio',file:'a'},potato:{kind:'image',file:'p'},loop:{kind:'image',file:'l'}};
  const api=vm.runInNewContext(js.slice(js.indexOf('function documentChanges('))+'\n'+html.slice(html.indexOf('function validatePromptImage('),html.indexOf('function drawDocumentEditor('))+
    '\n({documentChanges,updatePrompt,validatePromptImage})',{VideoDuration:require('../app/video-duration'),byId:id=>nodes[id],displayPrompt:x=>x.gen.prompt,drawEdges(){},ancestors:id=>new Set(id==='loop'?['shot']:[])});
  const check=id=>api.validatePromptImage('shot',id);
  const edit=(text,after)=>api.documentChanges(text,[{原文:text,改为:after}],check).value;
  for(const id of ['missing','voice','loop'])assert.throws(()=>edit('楼道','楼道{{image:'+id+'}}'));
  assert.throws(()=>edit('楼道{{audio:voice}}','楼道{{image:potato}}'));
  assert.throws(()=>edit('楼道','楼道{{audio:voice}}'));
  const value=edit('楼道','楼道{{image:potato}}');
  api.updatePrompt(n,value,true);
  assert.equal(n.gen.keepInputImages,true);
  assert.equal(n.refs.map(r=>r.id).join(','),'potato,voice');
  assert.equal(edit('楼道{{audio:voice}}',value+'{{audio:voice}}'),value+'{{audio:voice}}');
});
