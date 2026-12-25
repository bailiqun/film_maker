'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {apply,context}=require('../app/cut-assistant');
const {chat}=require('../agent');
const asset={id:'song',file:'assets/song.wav',kind:'audio',duration:10,title:'配乐'};
const model={clips:['a','b'].map((uid,i)=>({uid,id:'v',lane:'main',title:'镜头',file:'assets/x.mp4',at:i*4,start:1,end:5,volume:1}))};

test('chat batch is atomic and uses project assets, not supplied paths',()=>{
  const {next}=apply(model,[asset],[
    {op:'transition',clip:'a',name:'叠化',duration:.6},
    {op:'caption',text:'旁白',at:2,duration:3},
    {op:'grade',clip:'b',name:'青橙',intensity:.6},
    {op:'insert',asset:'song',at:1,volume:.2}
  ]);
  assert.equal(next.clips[0].transition.to,'b');
  assert.equal(next.clips[2].title,'旁白');
  assert.equal(next.clips[3].look,'teal');
  assert.equal(next.clips[4].file,asset.file);
  assert.equal(next.clips[4].volume,.2);
  assert.equal(model.clips.length,2);assert.equal(model.clips[0].transition,undefined);
  assert.throws(()=>apply(model,[asset],[{op:'insert',asset:'song',file:'anything',at:1}]),/不支持/);
});
test('reject overlap, missing targets, invalid batches and locked lanes',()=>{
  const set={op:'set',clip:'a',volume:.4};
  assert.throws(()=>apply({...model,locks:{main:true}},[],[set]),/锁定/);
  assert.throws(()=>apply(model,[],[set,{op:'set',clip:'b',at:1}]),/重叠/);
  assert.throws(()=>apply(model,[],[set,{op:'remove',clip:'missing'}]),/不存在/);
  assert.throws(()=>apply(model,[],[{op:'split',clip:'b',at:4}]),/数值/);
  assert.throws(()=>apply(model,[],[{op:'transition',clip:'b',name:'过黑'}]),/相邻/);
  assert.equal(model.clips[0].volume,1);
});
test('split and trim use timeline seconds at clip speed',()=>{
  const {next}=apply(model,[],[{op:'set',clip:'a',speed:2,trimStart:.5},{op:'split',clip:'a',at:1}]);
  assert.equal(next.clips[0].start,2);assert.equal(next.clips[0].end,4);
  assert.equal(next.clips[2].start,4);assert.equal(next.clips[2].at,1);
});
test('agent receives only cut_edit and fresh timeline context, without mutating the transcript',async t=>{
  const messages=[{role:'user',content:'分割这段'}],turns=[];
  const ops=[{op:'split',clip:'b',at:5}];
  t.mock.method(globalThis,'fetch',async(_,options)=>{
    turns.push(JSON.parse(options.body));
    const delta=turns.length===1?{tool_calls:[{index:0,id:'edit',function:{name:'cut_edit',arguments:JSON.stringify({ops})}}]}:{content:'完成'};
    return new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n');
  });
  const body={messages,cutContext:context(model,[asset],'b',5),mode:'byok',key:'test',model:'test'};
  const scope={project:'test',tools:[{name:'canvas_write_doc'}],emit(){},signal:new AbortController().signal,
    applyCut:async input=>{assert.deepEqual(input,ops);return {applied:true};}};
  await chat(body,scope);
  assert.deepEqual(turns[0].tools.map(t=>t.function.name),['cut_edit']);
  assert.match(turns[0].messages.at(-1).content,/"playhead":5,"selected":"b"/);
  assert.doesNotMatch(turns[0].messages.at(-1).content,/assets\//);
  assert.equal(messages[0].content,'分割这段');
  assert.equal(JSON.parse(turns[1].messages.at(-1).content).applied,true);
  await assert.rejects(chat(body,{...scope,applyCut:undefined}),/上下文无效/);
});

test('cut_asr reads the editor snapshot without handing audio paths to the agent',async t=>{
  let n=0,calls=0;
  t.mock.method(globalThis,'fetch',async(_,options)=>{
    const body=JSON.parse(options.body);
    assert.deepEqual(body.tools.map(t=>t.function.name),['cut_edit','cut_asr']);
    assert.doesNotMatch(options.body,/private-source.wav/);
    if(n)assert.match(body.messages.at(-1).content,/油香嫂/);
    const delta=n++?{content:'完成'}:{tool_calls:[{index:0,id:'asr',function:{name:'cut_asr',arguments:'{}'}}]};
    return new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n');
  });
  await chat({messages:[{role:'user',content:'自动生成字幕'}],cutContext:context(model,[asset],'b',5),
    cutAudio:[{file:'private-source.wav'}],mode:'byok',key:'test',model:'test'},
    {project:'test',tools:[],emit(){},signal:new AbortController().signal,applyCut(){},
      recognizeCut(){calls++;return {entries:[{title:'油香嫂',at:1,until:2}]};}});
  assert.equal(calls,1);
});
