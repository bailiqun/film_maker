'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {compileFunction} = require('node:vm');

test('video generation saves a receipt in the version and log, local attachment adds no charge', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-spend-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'projects','test'), source=path.join(root,'fixture.mp4');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(source,'test video');
  await fs.writeFile(path.join(dir,'project.json'),JSON.stringify({id:'test',nodes:[
    {id:'shot',kind:'video',title:'测试',gen:{tool:'video',model:'seedance-2.5',prompt:'sample',params:{draft:true}}}
  ]}));
  // Exercise the actual storage paths without opening ports or paying for a generation.
  const filename=require.resolve('../server'), localRequire=createRequire(filename);
  const http={createServer:()=>({on(){},listen(){}})};
  const init=compileFunction(await fs.readFile(filename,'utf8')+`
    videoCapabilities=async()=>({'seedance-2.5':{image:1}});
    upCall=async()=>({content:[{type:'text',text:JSON.stringify(response)}]});
    return callTool;
  `,['require','__dirname','response'],{filename});
  const response={path:source,provider:'beiyan',data:{taskId:'A',platformDeduction:'18.14',totalTokens:259194,files:[{fileURL:'private'}]}};
  const call=init(name=>name==='http'?http:localRequire(name),root,response);
  const args={project:'test',node:'shot'};
  await call('canvas_generate',args);
  await call('canvas_attach_file',{...args,source,localEdit:true});
  const [shot]=(await call('canvas_get_project',{project:'test',full:true})).nodes;
  assert.deepEqual(shot.videoSpending,{total:'18.14',missing:0});
  const {versions}=JSON.parse(await fs.readFile(path.join(dir,'project.json'),'utf8')).nodes[0];
  assert.equal(versions[0].platformDeduction,'18.14');
  assert.equal(versions[0].totalTokens,259194);
  assert.equal(versions[0].taskId,'A');
  assert.equal(versions[0].files,undefined);
  assert.equal(versions[1].localEdit,true);
  const log=(await fs.readFile(path.join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(log.find(e=>e.taskId==='A').platformDeduction,'18.14');
});
