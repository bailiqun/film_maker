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
