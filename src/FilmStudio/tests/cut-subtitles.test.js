const test=require('node:test');
const assert=require('node:assert/strict');
const {captions,transcribe,recognize,correct}=require('../cut-subtitles');

test('preserve millisecond boundaries, discard invalid rows and clip overlaps',()=>{
  const rows=captions([{text:'noise',start_time:null,end_time:650},
    {text:'one',start_time:1050,end_time:3000},{text:'two',start_time:2900,end_time:4100}],4);
  assert.deepEqual(rows,[{at:1.05,until:3,title:'one'},{at:3,until:4,title:'two'}]);
});
test('split long sentences without changing overall timing',()=>{
  const text='这是第一句对白，第二句接着介绍产品的制作过程。';
  const rows=captions([{text,start_time:500,end_time:6000}],10);
  assert.ok(rows.length>1);
  assert.equal(rows.map(r=>r.title).join(''),text);
  assert.equal(rows[0].at,.5);
  assert.equal(rows.at(-1).until,6);
});
test('music, muted clips and detached originals cannot trigger recognition',async()=>{
  await assert.rejects(transcribe([{lane:'music',volume:1},{lane:'voice',volume:0},
    {lane:'main',volume:1,detached:true}],{},null,null),/没有可识别/);
});
test('permission failures stay actionable and do not expose provider payloads',async()=>{
  await assert.rejects(recognize(async()=>({isError:true,content:[{type:'text',text:'45000030 secret'}]}),Buffer.alloc(0),[]),
    e=>/volc.bigasr.auc_turbo/.test(e.message)&&!e.message.includes('secret'));
});
test('proofreading cannot add a line or change timing',async()=>{
  const items=[{at:1,until:2,title:'油香扫'}];
  await assert.rejects(correct(items,async()=>'[]'));
  assert.equal(items[0].title,'油香扫');
  await correct(items,async()=>'["油香嫂"]');
  assert.deepEqual(items,[{at:1,until:2,title:'油香嫂'}]);
});
test('send mono audio and hotwords through MCP asr after timeline trim and delay',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'fs-asr-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'source.wav');
  require('node:child_process').execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=250:duration=2',file]);
  const clip={lane:'voice',volume:1,id:'a',file:'source.wav',at:1,start:.5,end:1.5};
  const rows=await transcribe([clip],{nodes:[{...clip,kind:'audio'}]},()=>file,async(name,args)=>{
    assert.equal(name,'asr');
    assert.deepEqual(args.hotwords,['油香嫂','枸杞']);
    const wav=Buffer.from(args.audio.split(',')[1],'base64');
    assert.equal(wav.readUInt16LE(22),1);
    assert.equal(wav.readUInt32LE(24),16000);
    assert.ok(wav.subarray(100,30000).every(b=>!b));
    assert.ok(wav.subarray(34000).some(Boolean));
    return {content:[{type:'text',text:JSON.stringify({utterances:[{text:'油香嫂',start_time:1100,end_time:1900}]})}]};
  },undefined,'油香嫂、枸杞 油香嫂');
  assert.deepEqual(rows,[{title:'油香嫂',at:1.1,until:1.9}]);
});

const timeline=require('../app/cut-model');
test('old captions move out of title tracks, retaining visibility, locks and export order',()=>{
  const model={lanes:['text-1','main'],hidden:{'text-1':true},locks:{'text-1':true},clips:[
    {lane:'text-1',title:'片头',baseline:.5,font:.09},
    {lane:'text-1',title:'手动字幕',baseline:.88,font:.052},
    {lane:'text-1',title:'对白',autoCaption:true,font:.08},
    {lane:'main',title:'素材'}
  ]};
  timeline.migrateCaptions(model);timeline.migrateCaptions(model);
  assert.deepEqual(model.lanes,['caption-1','text-1','main']);
  assert.deepEqual(model.clips.map(c=>c.lane),['text-1','caption-1','caption-1','main']);
  assert.equal(model.hidden['caption-1'],true);
  assert.equal(model.locks['caption-1'],true);
  assert.deepEqual(timeline.previewSpec(model).clips.map(c=>c.title),['素材']);
  assert.deepEqual([...timeline.renderLanes(model.lanes).values()],['main','text-1','text-2']);
});
test('extend caption start before original recognition, snapping to previous cue',()=>{
  const c={lane:'caption-1',start:0,end:2,at:4};
  const prev={...c,at:1};
  const range=timeline.trimRange(c,true,-1.1,30,86400);
  const snapped=timeline.snapTrim([prev,c],c,range,true,32,30,86400);
  assert.equal(snapped.at,3);
  assert.equal(timeline.end(snapped),6);
  assert.equal(snapped.start,0);
});
test('agent caption can be corrected independently and respects locked tracks',()=>{
  const {apply}=require('../app/cut-assistant');
  const {next,selected}=apply({clips:[{uid:'t',lane:'text-1',at:0,start:0,end:1,title:'标题'}]},[],
    [{op:'caption',text:'油香扫',at:2,duration:3}]);
  assert.equal(next.clips[1].lane,'caption-1');
  const ops=[{op:'set',clip:selected,text:'油香嫂'}];
  assert.equal(apply(next,[],ops).next.clips[1].title,'油香嫂');
  next.locks={'caption-1':true};
  assert.throws(()=>apply(next,[],ops),/锁定/);
});
