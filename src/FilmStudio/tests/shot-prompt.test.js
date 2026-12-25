'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {chat}=require('../agent');

test('short video mentions reach the shot instructions in both single and episode projects',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    requests.push(JSON.parse(options.body));
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'完成'}}]})+'\n\ndata: [DONE]\n');
  });
  const content='{{讨账|shot-v06}}\u00a0这个分镜按照skill来优化一下';
  const tools=[{name:'canvas_get_project'},{name:'canvas_upsert_node'}];
  for(const series of [undefined,{id:'demo',role:'episode',episode:4,library:'demo-library'}]){
    await chat({mode:'byok',key:'dummy',model:'fixture',messages:[{role:'user',content}]},
      {project:'fixture',series,tools,emit(){},signal:new AbortController().signal});
    const {messages}=requests.at(-1);
    assert.equal(messages.at(-1).content,content);
    const system=messages[0].content;
    assert.equal(system.includes('## 分集工程'),!!series);
    assert.match(system,/生成提示词只依赖本次输入/);
    const route=system.match(/## 控制台点名视频节点优化\n([\s\S]*?)(?=\n## |$)/)?.[1] || '';
    for(const term of ['gen.prompt','镜头1','镜头2','机位','焦点','promptFile','updateOnly','不调用 `canvas_generate`']){
      assert.ok(route.includes(term),term);
    }
  }
});

test('video prompt edits receive the same reference rules in selection mode',async t=>{
  let system;
  t.mock.method(globalThis,'fetch',async (_,options)=>{
    system=JSON.parse(options.body).messages[0].content;
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'完成'}}]})+'\n\ndata: [DONE]\n');
  });
  await chat({mode:'byok',key:'dummy',model:'fixture',messages:[{role:'user',content:'这张图用作首帧'}],
    documentContext:{节点ID:'clip',节点类型:'video',类型:'prompt',选区:'{{image:still}}是上一镜尾帧'}},
    {project:'fixture',tools:[],applyPatch(){},emit(){},signal:new AbortController().signal});
  assert.match(system,/生成提示词只依赖本次输入/);
  assert.match(system,/作为视频首帧/);
});

test('prompt selection tells video from image and keeps the surrounding shots separate',()=>{
  const source=readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  let bridge;
  const mount=runInNewContext(source+'\nmountDocumentAI',{
    window:{addEventListener(){},creationAgent:{dock(_,editor){bridge=editor;}}},
    MutationObserver:class{observe(){}},
    document:{addEventListener(){},createElement(){return {append(){},setAttribute(){}};}}
  });
  for(const kind of ['video','image']){
    const panel={append(){},classList:{add(){}},querySelector(){},addEventListener(){}};
    const bar={insertAdjacentHTML(){},lastElementChild:{setAttribute(){}}};
    mount({panel,bar,article:{parentElement:{addEventListener(){}},addEventListener(){}},blocks:['甲\n乙\n丙'],
      title:'样例',nodeId:'sample',kind,field:'prompt'}).toggle();
    const items=[];
    let part;
    bridge.menu({append(el){items.push(el);},replaceChildren(){items.length=0;}},'段落',ref=>{part=ref;});
    items.filter(el=>el.onclick)[1].onclick({detail:0});
    const {data}=bridge.request([part]);
    assert.equal(data.节点类型,kind);
    assert.equal(data.类型,'prompt');
    assert.deepEqual([data.上文,data.选区,data.下文],['甲\n','乙','\n丙']);
  }
});

test('引用只包含选中的文字，保留重复文本位置和素材的源码偏移',()=>{
  const source=readFileSync(require.resolve('../app/document-ai.js'),'utf8');
  const {selectionPart,resolve}=runInNewContext(source.slice(source.indexOf('  function paragraphs()'),source.indexOf('  function clear()'))+
    '\n({selectionPart,resolve})',{
    field:'prompt',nodeId:'n',title:'测试',blocks:['甲乙甲乙\n丙{{image:a}}丁戊'],
    article:{contains:()=>true,children:[{childNodes:[
      {nodeType:3,data:'甲乙甲乙\n丙'},{dataset:{imageToken:'{{image:a}}'}},{nodeType:3,data:'丁戊'}
    ]}]},
    promptLength:s=>Array.from(s.replace('{{image:a}}','▧')).length
  });
  const nodes=[];
  function pick(a,x,b,y){
    const range={intersectsNode(n){if(n.childNodes){nodes.splice(0,nodes.length,...n.childNodes);return true;}
      return nodes.indexOf(n)>=a && nodes.indexOf(n)<=b;},
      get startContainer(){return nodes[a];},get endContainer(){return nodes[b];},startOffset:x,endOffset:y};
    return selectionPart(range);
  }
  const second=pick(0,2,0,4);
  assert.equal(second.title,'第1段 · 第3–4字');
  assert.equal(resolve(second).first.start,2);
  assert.equal(pick(2,0,2,2).title,'第2段 · 第3–4字');
  const multi=pick(0,3,2,1);
  assert.equal(resolve(multi).text,'乙\n丙{{image:a}}丁');
  assert.equal(resolve({...multi,stop:999}),undefined);
});
