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
  const updates=[];
  const result=await exportCut([main,top,audio,{...top,at:1,hidden:true}],{nodes},resolve,dir,{fps:25},event=>updates.push(event));
  assert.equal(updates.at(-1).stage,'mux');
  const frames=updates.slice(0,-1).map(event=>event.frames);
  assert.equal(frames[0],0);assert.ok(frames.includes(25));assert.equal(frames.at(-1),50);
  assert.ok(frames.every((n,i)=>!i||n>frames[i-1]));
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
  assert.deepEqual(lanes(JSON.parse(JSON.stringify(m))),['main']);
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

test('preview follows cuts and track mix but keeps subtitles live',()=>{
  const {previewSpec}=require('../app/cut-model');
  const m={clips:[{id:'v',lane:'main',at:0,start:0,end:5,detached:true},
    {id:'a',lane:'voice',volume:.5},{lane:'text-1',title:'字幕'}]};
  const spec=previewSpec(m);
  assert.equal(spec.clips.length,2);
  assert.equal(spec.clips[0].detached,true);
  m.clips[2].title='新字幕';
  assert.deepEqual(previewSpec(m),spec);
  m.clips[0].start=1;
  assert.notDeepEqual(previewSpec(m),spec);
  m.mutes={voice:true};m.hidden={main:true};
  assert.equal(previewSpec(m).clips[1].volume,0);
  assert.equal(previewSpec(m).clips[0].hidden,true);
  assert.equal(m.clips[1].volume,.5);
});

test('saved cut renders a retained clip with a sub-microsecond seek offset',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-preview-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const resolve=name=>path.join(dir,name);
  fs.mkdirSync(resolve('assets'));
  const clip={id:'retained',file:'assets/shot.mp4',lane:'main',at:1/24-1e-16,start:0,end:.5};
  run('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=160x90:r=24:d=1','-c:v','libx264',resolve(clip.file)]);
  const project={nodes:[],cutTimeline:{clips:[clip]}};
  const result=await exportCut([clip],project,resolve,dir,{fps:24});
  const count=run('ffprobe',['-v','error','-select_streams','v','-show_entries','stream=nb_frames','-of','csv=p=0',resolve(result)]);
  assert.equal(Number(count),13);
  await assert.rejects(exportCut([{...clip,file:'assets/other.mp4'}],project,resolve,dir),/找不到片段/);
});

test('dragging across a fractional edit snaps on either side, including at maximum zoom',()=>{
  const {snapDrop,end}=require('../app/cut-model');
  const a={lane:'main',at:1543/24,start:0,end:289/24};
  const b={lane:'main',at:end(a)+.032,start:.875,end:6.458333};
  const right={...a,at:end(b)};
  for(const scale of [32,480])for(const dx of [-.032,.031]){
    const dest=snapDrop([a,b,right],b,'main',end(a)+dx,scale,24);
    assert.equal(dest.at,end(a));assert.equal(dest.edge,end(a));
  }
  assert.equal(snapDrop([a,b],b,'main',end(a)+1,480,24).edge,undefined);
  assert.equal(snapDrop([a,b],b,'overlay',end(a)+.01,480,24).edge,end(a));
  const after={...a,at:100};
  assert.equal(snapDrop([a,b,after],b,'main',100-length(b)+.02,480,24).at,100-length(b));
});
test('extending trim handles stops exactly at neighbours without exceeding media bounds',()=>{
  const {snapTrim,end}=require('../app/cut-model');
  const a={lane:'main',at:0,start:0,end:2},b={lane:'main',at:2.032,start:1,end:5,speed:2};
  const left=snapTrim([a,b],b,{...b,at:1.98},true,480,24,6);
  assert.equal(left.at,end(a));assert.equal(end(left),end(b));
  const right=snapTrim([a,b],a,{...a,end:2.05},false,480,24,3);
  assert.equal(end(right),b.at);
  assert.equal(snapTrim([a,b],a,{...a,end:2.01},false,480,24,2.01).end,2.01);
});

test('main handles trim only the chosen source end and ripple later clips, preserving gaps',()=>{
  const {trimRange,applyTrim,end}=require('../app/cut-model');
  const head={lane:'main',at:0,start:0,end:4};
  const cut={lane:'main',at:4,start:4,end:12};
  const following={lane:'main',at:12,start:0,end:5};
  const last={lane:'main',at:18,start:0,end:2};
  const sound={lane:'voice',at:12,start:0,end:2};
  const clips=[following,head,last,sound,cut];
  applyTrim(clips,cut,trimRange(cut,true,2,24,15));
  assert.deepEqual([cut.at,cut.start,cut.end,following.at,last.at],[4,6,12,10,16]);
  applyTrim(clips,cut,trimRange(cut,false,-1,24,15));
  assert.deepEqual([cut.at,cut.start,cut.end,following.at,last.at],[4,6,11,9,15]);
  assert.equal(end(cut),following.at);assert.equal(end(head),cut.at);assert.equal(sound.at,12);
  applyTrim(clips,cut,trimRange(cut,true,-2,24,15));
  assert.equal(cut.start,4);assert.equal(following.at,11);
});
test('speed, one-frame minimum, source limits and independent lanes during trim',()=>{
  const {trimRange,applyTrim}=require('../app/cut-model');
  const c={lane:'main',at:0,start:3,end:11,speed:2};
  assert.equal(trimRange(c,true,.5,24,12).start,4);
  assert.equal(trimRange(c,false,-.5,24,12).end,10);
  assert.equal(trimRange(c,true,-9,24,12).start,0);
  assert.equal(trimRange(c,false,9,24,12).end,12);
  for(const left of [true,false]){
    const r=trimRange(c,left,left?10:-10,24,12);
    assert.ok(Math.abs(length(r)-1/24)<1e-8);
  }
  const overlay={...c,lane:'overlay',at:1};
  applyTrim([overlay,c],overlay,trimRange(overlay,true,1,24,12));
  assert.deepEqual([overlay.at,overlay.start,overlay.end,c.at],[2,5,11,0]);
});

test('main preview retains pixels across stalled decoders, seeks and size changes',()=>{
  const {frameSurface}=require('../app/cut-model');
  let screen;
  const view=frameSurface({append:c=>screen=c},()=>({
    getContext(){return {drawImage:v=>{if(v.fail)throw Error('not decoded');this.pixel=v.pixel;}};},
    replaceWith(c){assert.ok(c.pixel);screen=c;},remove(){screen=null;}
  }));
  const c={start:.875,end:14};
  const a={readyState:4,videoWidth:1280,videoHeight:720,pixel:'phone'};
  const b={...a,pixel:'reply',readyState:1};
  view.paint(a,c,13.95);
  const original=screen;
  for(let i=0;i<120;i++)view.paint(b,c,1);
  b.readyState=4;b.seeking=true;view.paint(b,c,1);
  b.seeking=false;view.paint(b,c,0);
  assert.equal(screen.pixel,'phone');
  for(let i=0;i<100;i++){
    view.paint(b,c,1);assert.equal(screen.pixel,'reply');
    view.paint(a,c,13.95);assert.equal(screen.pixel,'phone');
    view.paint({...a,pixel:'black'},c,14);assert.equal(screen.pixel,'phone');
  }
  assert.equal(screen,original);
  b.videoWidth=1920;b.videoHeight=1080;b.fail=true;view.paint(b,c,1);
  assert.equal(screen,original);assert.equal(screen.pixel,'phone');
  b.fail=false;view.paint(b,c,1);assert.equal(screen.pixel,'reply');
  view.clear();assert.equal(screen,null);
});

test('video picker lists unique takes, distinguishes canvas default and preserves an unlisted old clip',()=>{
  const {videoVersions}=require('../app/cut-model');
  const node={kind:'video',file:'a',versions:[{file:'a',v:1},{file:'b',v:2},{file:'b',v:3}]};
  assert.deepEqual(videoVersions(node,'c'),[{file:'b',label:'V3'},{file:'a',label:'V1 · 画布当前'},{file:'c',label:'原片段'}]);
  assert.equal(node.file,'a');
});
test('version switch keeps trims and settings, moves a late in-point, ripples only for short sources',()=>{
  const {versionRange,applyTrim}=require('../app/cut-model');
  const clip={id:'v',uid:'a',lane:'main',at:0,start:3,end:9,speed:2,volume:.5,x:.3};
  const next={...clip,uid:'b',at:3},other={...next,lane:'overlay'};
  assert.deepEqual(versionRange(clip,12,24),{start:3,end:9});
  assert.deepEqual(versionRange(clip,7,24),{start:1,end:7});
  applyTrim([clip,next,other],clip,{...clip,...versionRange(clip,4,24)});
  assert.deepEqual([clip.start,clip.end,clip.volume,clip.x,clip.speed,next.at,other.at,next.start],[0,4,.5,.3,2,2,3,3]);
  assert.throws(()=>versionRange(clip,0,24));
});

test('cross-track snapping aligns either edge to either edge, respecting destination occupancy',()=>{
  const {snapDrop,end}=require('../app/cut-model');
  const a={lane:'main',at:10,start:1,end:9,speed:2};
  const b={lane:'overlay',at:20,start:2,end:5};
  for(const edge of [a.at,end(a)])for(const at of [edge,edge-length(b)]){
    assert.deepEqual(snapDrop([a,b],b,'overlay',at+.02,240,24),{at,edge});
  }
  const occupied={...b,at:14};
  assert.equal(snapDrop([a,b,occupied],b,'overlay',14.01,240,24).edge,undefined);
  assert.equal(snapDrop([a,b],b,'overlay',20.01,240,24).edge,undefined);
  assert.equal(snapDrop([a,b],a,'main',19.98,240,24).at,20);
});
test('cross-track trim respects speed, frame minimum and source bounds',()=>{
  const {snapTrim,end}=require('../app/cut-model');
  const a={lane:'main',at:10,start:0,end:3};
  const b={lane:'overlay',at:9,start:0,end:10,speed:2};
  const left=snapTrim([a,b],b,{...b,at:10.02,start:2.04},true,240,24,10);
  assert.equal(left.at,10);assert.equal(left.start,2);
  const right=snapTrim([a,b],b,{...b,end:7.96},false,240,24,10);
  assert.equal(end(right),13);
  assert.equal(snapTrim([a,b],b,{...b,end:7.96},false,240,24,7.97).end,7.96);
});
test('main ripple can extend past a neighbour and align to an overlay edge',()=>{
  const {snapTrim,applyTrim}=require('../app/cut-model');
  const c={lane:'main',at:0,start:0,end:4},next={...c,at:4},overlay={...c,lane:'overlay',at:5};
  const clips=[c,next,overlay];
  const range=snapTrim(clips,c,{...c,end:4.98},false,240,24,8,true);
  applyTrim(clips,c,range);
  assert.equal(c.end,5);assert.equal(next.at,5);assert.equal(overlay.at,5);
});
test('a touching split tail can follow a small cross-lane snap but unrelated clips cannot',()=>{
  const {snapDrop,end}=require('../app/cut-model');
  const a={lane:'main',at:101,start:0,end:15.04},b={lane:'overlay',at:115.6,start:0,end:14,file:'v.mp4',id:'v'};
  const tail={...b,at:end(b),start:13.2};
  const drop=()=>snapDrop([a,b,tail],b,b.lane,end(a)-.05,54,24);
  assert.equal(drop().at,end(a));assert.deepEqual(drop().following,[tail]);
  tail.file='v6.mp4';assert.equal(drop().edge,end(a));tail.id='other';assert.equal(drop().edge,undefined);
});
test('grade presets have unique transforms and render across edit points',async t=>{
  const looks=require('../app/cut-looks');
  assert.equal(new Set(looks.all.map(p=>p.id)).size,looks.all.length);
  assert.equal(new Set(looks.all.map(p=>JSON.stringify(looks.tone({look:p.id})))).size,looks.all.length);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-grade-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const resolve=name=>path.join(dir,name),file='card.mp4';
  run('ffmpeg',['-v','error','-f','lavfi','-i','color=0xab7357:s=160x90:d=2','-c:v','libx264',resolve(file)]);
  const main={file,id:'card',kind:'video',lane:'main',start:0,end:2,at:0};
  const grades=['mono','teal','snow','mono'].map((look,i)=>({
    lane:'grade-1',look,intensity:i===3?0:1,start:0,end:.5,at:i*.5
  }));
  const project={nodes:[main]};
  const output=await exportCut([main,...grades],project,resolve,dir,{fps:24});
  const pixels=run('ffmpeg',['-v','error','-i',resolve(output),'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  const frame=i=>[...pixels.subarray(i*3,i*3+3)];
  const original=frame(42);
  assert.ok(original[0]>original[2]+60);
  for(const [i,c] of grades.slice(0,3).entries()){
    const {sat,rgb}=looks.tone(c),luma=original.reduce((v,x,j)=>v+x*[.213,.715,.072][j],0);
    const actual=frame(i*12+6);
    rgb.forEach(([gain,bias],j)=>{
      const expected=(luma+(original[j]-luma)*sat)*gain+bias;
      assert.ok(Math.abs(expected-actual[j])<7,c.look+' '+actual[j]+' vs '+expected);
    });
  }
  await assert.rejects(exportCut([{...grades[0],intensity:2}],project,resolve,dir),/intensity/);
});
test('transitions bind adjacent IDs, respect short clips and never overlap',()=>{
  const {joins}=require('../app/cut-model');
  const a={uid:'a',lane:'main',start:0,end:1,at:0,transition:{id:'mix',to:'b',duration:2}};
  const b={...a,uid:'b',at:1,end:.4,speed:2};
  assert.equal(joins([b,a],30)[0].half,.1);
  assert.equal(joins([a,{...b,uid:'new'}],30)[0].preset,null);
  assert.deepEqual(joins([a,{...b,at:1.5}],30),[]);
  assert.deepEqual(joins([a,{...b,lane:'overlay'}],30),[]);
});
test('all transitions bridge red and blue without changing duration or audio',async t=>{
  const {transitions}=require('../app/cut-model');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-joins-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const resolve=name=>path.join(dir,name),nodes=[];
  for(const id of ['red','blue']){
    const file=id+'.mp4';
    run('ffmpeg',['-v','error','-f','lavfi','-i','color='+id+':s=160x90:d=1:r=20','-f','lavfi','-i','sine=d=1','-c:v','libx264',resolve(file)]);
    nodes.push({id,file,kind:'video'});
  }
  for(const {id} of transitions){
    const clips=nodes.map((n,i)=>({...n,lane:'main',uid:n.id,start:0,end:1,at:i}));
    clips[0].transition={id,to:'blue',duration:.5};
    const file=resolve(await exportCut(clips,{nodes},resolve,dir,{fps:24}));
    const raw=run('ffmpeg',['-v','error','-i',file,'-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:3e6});
    assert.equal(raw.length,48*160*90*3,id);
    const color=(i,x=80,y=44)=>[...raw.subarray(((i*90+y)*160+x)*3,((i*90+y)*160+x)*3+3)];
    assert.ok(color(10)[0]>220&&color(38)[2]>220);
    const mid=color(24);
    if(id==='mix')assert.ok(mid[0]>100&&mid[2]>100,id+' '+mid);
    if(id==='black')assert.ok(Math.max(...mid)<20);
    if(id==='white')assert.ok(Math.min(...mid)>230);
    if(id==='up'||id==='left')assert.ok(color(24,20,12)[0]>220&&color(24,140,74)[2]>220,id);
    const audio=run('ffmpeg',['-v','error','-i',file,'-ac','1','-ar','48000','-f','s16le','-']);
    assert.ok(Math.abs(audio.length-192000)<4096&&audio.some(x=>x));
  }
});

test('only occupied lanes survive old defaults, edits and reloads',()=>{
  const {lanes,compact,placeInGap,previewSpec,layer}=require('../app/cut-model');
  assert.deepEqual(lanes({clips:[],extra:['audio-1']}),[]);
  const a={lane:'main',at:0},b={lane:'main',at:2};
  const m={clips:[a,b],lanes:['grade-2','overlay','main','voice','music'],locks:{voice:true},mutes:{main:true},hidden:{overlay:true}};
  compact(m);
  assert.deepEqual(m.lanes,['main']);assert.deepEqual(m.locks,{});assert.deepEqual(m.hidden,{});
  placeInGap(m,b,0,'video-2',2);compact(m);
  assert.deepEqual(m.lanes,['video-2','main']);
  placeInGap(m,b,2,'video-3',2);compact(m);
  assert.deepEqual(lanes(JSON.parse(JSON.stringify(m))),['main','video-2']);
  const [top,bottom]=previewSpec(m).clips;
  assert.ok(layer(top.lane)>layer(bottom.lane));assert.equal(top.formatSource,true);
  assert.equal(top.volume,0);assert.equal(b.at,2);
  b.lane='main';compact(m);assert.deepEqual(m.lanes,['main']);
  placeInGap(m,{lane:'voice'},1,'audio-1',0);compact(m);
  assert.deepEqual(m.lanes,['main','audio-1']);
});
test('drop into the middle targets the track, boundaries insert between tracks',()=>{
  const {dropZone}=require('../app/cut-model');
  const rows=['grade-1','video-2','main','music'].map((lane,i)=>({lane,top:i*60,bottom:(i+1)*60}));
  for(const y of [115,120,126])assert.deepEqual(dropZone(rows,'video',y),{index:2});
  assert.deepEqual(dropZone(rows,'video',150),{lane:'main'});
  assert.deepEqual(dropZone(rows,'video',0),{index:1});
  assert.deepEqual(dropZone(rows,'video',260),{index:3});
  assert.deepEqual(dropZone([],'audio',100),{index:0});
});
test('video below main stays behind it and does not change the output format',async t=>{
  const {previewSpec}=require('../app/cut-model');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-stack-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const resolve=name=>path.join(dir,name);
  const nodes=['blue','red'].map((id,i)=>{
    const file=id+'.mp4';
    run('ffmpeg',['-v','error','-f','lavfi','-i','color='+id+':s='+(i?'160x90':'90x160')+':d=1','-c:v','libx264',resolve(file)]);
    return {file,id,kind:'video'};
  });
  const clips=nodes.map((n,i)=>({...n,lane:i?'main':'video-2',at:0,start:0,end:1}));
  const spec=previewSpec({lanes:['main','video-2'],clips});
  const file=resolve(await exportCut(spec.clips,{nodes},resolve,dir));
  const size=run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0',file]);
  assert.equal(size.toString().trim(),'160,90');
  const pixel=run('ffmpeg',['-v','error','-i',file,'-vf','crop=2:2','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.ok(pixel[0]>220&&pixel[2]<20);
});
test('live drag plans do not change the timeline until released',()=>{
  const {movePlan}=require('../app/cut-model');
  const a={lane:'main',at:0,start:0,end:2},b={...a,at:2},c={...a,at:4};
  const clips=[a,b,c],before=structuredClone(clips);
  const reorder=movePlan(clips,c,'main',.3,.6);
  assert.equal(reorder.dest,0);
  assert.deepEqual(clips.map(x=>reorder.moves.get(x)),[2,4,0]);
  const ripple=movePlan(clips,b,'main',2.125,3,[c]);
  assert.equal(ripple.moves.get(c),4.125);
  assert.equal(movePlan(clips,c,'main',3.9,4.4).blocked,true);
  assert.equal(movePlan(clips,c,'video-2',1.25,2).moves.get(c),1.25);
  assert.deepEqual(clips,before);
});
