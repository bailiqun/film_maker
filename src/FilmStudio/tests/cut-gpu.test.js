const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const run=require('node:child_process').execFileSync;
const {exportCut}=require('../cut-export');
const {load,presets}=require('../effect-packs');
const {transitions}=require('../app/cut-model');

function fixture(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cut-effects-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}
test('local manifests extend the editor and reject duplicate IDs and unknown operators',t=>{
  const dir=fixture(t),pack=path.join(dir,'test');
  fs.mkdirSync(pack);
  assert.ok(presets.length>=14);
  for(const p of presets)assert.ok(transitions.includes(p));
  const write=(id,op)=>fs.writeFileSync(path.join(pack,'manifest.json'),JSON.stringify({
    version:1,presets:[[id,'测试','光效',.6,'测试',op,.1]]
  }));
  write('demo','haze');assert.equal(load(dir)[0].name,'测试');
  write('mix','haze');assert.throws(()=>load(dir),/重复/);
  write('demo','custom');assert.throws(()=>load(dir),/无效/);
});
test('GPU wipes preserve layer alpha, direction and timing across split points',async t=>{
  const dir=fixture(t),resolve=f=>path.join(dir,f);
  const nodes=['lime','red','blue'].map(id=>{
    const file=id+'.mp4';
    run('ffmpeg',['-v','error','-f','lavfi','-i','color='+id+':s=160x96:r=30:d=3','-c:v','libx264',resolve(file)]);
    return {id,kind:'video',file};
  });
  const base={...nodes[0],lane:'main',at:0,start:0,end:3};
  const shots=[1,2,1].map((index,i)=>({...nodes[index],lane:'video-2',uid:'s'+i,
    at:i,start:0,end:1,w:.5,h:.5,transition:{id:'slant',to:'s'+(i+1),duration:.8}}));
  const grade={lane:'grade-1',at:.9,start:0,end:.2};
  const events=[];
  const file=await exportCut([base,...shots,grade],{nodes},resolve,dir,{fps:30},e=>events.push(e));
  assert.equal(events.filter(e=>e.stage==='transition').length,2);
  const data=run('ffmpeg',['-v','error','-i',resolve(file),'-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:5e6});
  assert.equal(data.length,90*160*96*3);
  const rgb=(frame,x,y)=>data.subarray((frame*160*96+y*160+x)*3).subarray(0,3);
  for(const frame of [25,30,35,55,60,65])assert.ok(rgb(frame,130,75)[1]>220);
  assert.ok(rgb(25,60,36)[0]>220);
  assert.ok(rgb(30,60,36)[2]>220);
  assert.ok(rgb(60,60,36)[0]>220);
});
