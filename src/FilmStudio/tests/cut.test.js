const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const run=require('node:child_process').execFileSync;
const {exportCut,analyzeCut}=require('../cut-export');
const {length,local,fade}=require('../app/cut-model');
test('source time and fades use timeline seconds',()=>{
  const c={at:2,start:4,end:8,speed:2};
  assert.equal(length(c),2);assert.equal(local(c,3),6);assert.equal(fade(c,3.75,0,1),.25);
});
test('independent tracks, picture in picture, separated sound and hidden video',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-render-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const resolve=name=>path.join(dir,name),nodes=[];
  for(const color of ['red','blue']){
    const file=color+'.mp4';
    run('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=160x90:d=2','-f','lavfi','-i','sine=d=2','-c:v','libx264',resolve(file)]);
    nodes.push({id:color,kind:'video',file});
  }
  const main={...nodes[0],lane:'main',at:0,start:0,end:2,detached:true};
  const top={...nodes[1],lane:'video-2',at:0,start:0,end:2,w:.5,h:.5,speed:2,volume:0};
  const audio={...main,detached:false,lane:'audio-1',fadeIn:.2};
  assert.equal((await analyzeCut(main,{nodes},resolve,'audio')).audio,true);
  const result=await exportCut([main,top,audio,{...top,at:1,hidden:true}],{nodes},resolve,dir,{fps:25});
  const rgb=run('ffmpeg',['-v','error','-i',resolve(result),'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:5e6});
  assert.equal(rgb.length,50*160*90*3);
  assert.ok(rgb[2]>200&&rgb[150*3]>200&&rgb[160*90*3*35]>200);
  const sound=run('ffmpeg',['-v','error','-i',resolve(result),'-f','s16le','-']);
  assert.ok(sound.some(v=>v>0));
  await assert.rejects(exportCut([main,main],{nodes},resolve,dir),/重叠/);
});
test('scene and silence analysis returns source timestamps and actual waveform peaks',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-analysis-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.mp4');
  run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=320x180:d=2','-f','lavfi','-i','color=blue:s=320x180:d=2','-f','lavfi','-i','sine=d=4','-filter_complex',"[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]volume=0:enable='between(t,1,2)'[a]",'-map','[v]','-map','[a]','-c:v','libx264',file]);
  const clip={id:'v',kind:'video',file,start:.4,end:3.8};
  const analyze=mode=>analyzeCut(clip,{nodes:[clip]},x=>x,mode);
  const scenes=await analyze('scenes'),silent=await analyze('silence'),wave=await analyze('wave');
  assert.equal(scenes.cuts.length,1);
  assert.ok(Math.abs(scenes.cuts[0]-2)<.05);
  assert.ok(Math.abs(silent.cuts[0]-1)<.05&&Math.abs(silent.cuts[1]-2)<.05);
  assert.ok(wave.peaks[10]>0&&wave.peaks[75]===0);
});

test('track deletion survives reload and leaves other lanes and locked clips untouched',()=>{
  const {lanes,deleteRow}=require('../app/cut-model');
  const m={clips:[{lane:'overlay'},{lane:'main'},{lane:'overlay'}],extra:['audio-1'],locks:{main:true},hidden:{overlay:true},mutes:{overlay:true}};
  deleteRow(m,'main');assert.equal(m.clips.length,3);
  deleteRow(m,'overlay');
  assert.deepEqual(m.clips,[{lane:'main'}]);
  assert.deepEqual(m.hidden,{});assert.deepEqual(m.mutes,{});
  assert.deepEqual(lanes(JSON.parse(JSON.stringify(m))),['main','voice','audio-1','music']);
  deleteRow(m,'audio-1');assert.ok(!lanes(m).includes('audio-1'));
});
test('insert above and below with reused IDs keeps preview and export stacking aligned',()=>{
  const {insertRow,layer,renderLanes}=require('../app/cut-model');
  const rows=['video-3','overlay','main','voice'];
  insertRow(rows,'video-2','video-3');
  insertRow(rows,'video-4','overlay',true);
  assert.deepEqual(rows,['video-2','video-3','overlay','video-4','main','voice']);
  const ids=renderLanes(rows);
  assert.deepEqual(rows.slice(0,5).map(l=>layer(ids.get(l))),[4,3,2,1,0]);
});
