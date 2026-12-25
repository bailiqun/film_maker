'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const timing=require('../app/video-duration');
const previous={tool:'video',model:'seedance-2.5',prompt:'原稿',params:{duration:5,draft:true,ratio:'9:16',resolution:'480p'}};
test('增删镜头重新计时，保留其他参数与旧快照',()=>{
  const revised=timing.merge(previous,{prompt:'镜头1\n开门\n镜头2\n对话',params:{duration:15}});
  assert.deepEqual(revised.params,{...previous.params,duration:15});
  assert.equal(previous.params.duration,5);
  assert.equal(timing.merge(revised,{prompt:'总时长：6秒\n关门'}).params.duration,6);
  assert.throws(()=>timing.merge(previous,{prompt:'无时码新增对白'}),/重新计时/);
  assert.throws(()=>timing.merge(previous,{prompt:'总时长31秒'}),/拆组/);
});
test('按组内时码识别，忽略对白、局部动作与绝对时间',()=>{
  for(const prompt of ['【镜头1】0-5秒 开门\n【镜头2】5–15秒 对话','镜头1｜0–5s\n镜头2｜5–14.6s','0到15秒','【总时长】15秒']){
    assert.equal(timing.seconds(prompt),15,prompt);
  }
  for(const prompt of ['镜头1\n他说“等15秒”，停顿2秒','镜头2 12-18秒','镜头1 0-5秒 开门\n镜头2 进屋交谈','看素材0-15秒'])assert.equal(timing.seconds(prompt),undefined);
});
test('编辑器附带整组时长，限制模型上限',async()=>{
  const call=require('../document-tools').create({context:{节点ID:'v',节点类型:'video',类型:'prompt',选区:'开门'},signal:new AbortController().signal,applyPatch:p=>p});
  const edit={before:'开门',after:'开门后交谈'};
  assert.equal((await call('document_patch',{...edit,duration:15})).duration,15);
  await assert.rejects(call('document_patch',{...edit,duration:16}),/拆组/);
});
test('旧稿参数只有5秒时，在实际生成入口截获15秒请求，不调用供应商',async t=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const filename=require.resolve('../server'),local=require('node:module').createRequire(filename);
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'studio-duration-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'config.json'),JSON.stringify({mcpWorkspace:root}));
  const setup=vm.compileFunction(fs.readFileSync(filename,'utf8')+`
    return async node=>{
      loadProject=async()=>({nodes:[node]});
      videoCapabilities=async()=>({'seedance-2.5':{image:9,audio:3}});
      appendEvent=async()=>{};
      let request;
      upCall=async(name,args)=>{request={name,args};throw Error('mock-stop')};
      try{await generate('demo',node.id)}catch(e){if(e.message!=='mock-stop')throw e}
      return request;
    };`,['require','__dirname','module']);
  const run=setup(key=>key==='http'?{createServer:()=>({on(){},listen(){}})}:local(key),root,{});
  const {name,args}=await run({id:'shot',kind:'video',gen:{...previous,prompt:'0-5秒 开门\n5-15秒 交谈'}});
  assert.equal(name,'gen_video');
  assert.equal(args.duration,15);
  assert.equal(args.ratio,'9:16');
  assert.equal(args.draft,true);
});
