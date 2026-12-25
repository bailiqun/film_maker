'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const Previews=require('../app/canvas-previews');

function board(urls){
  const frames=[],loads=[],disposed=[],view={x:0,y:0,k:1};
  let moving=false;
  const nodes=urls.map((_,id)=>({id,x:100,y:100}));
  const slots=urls.map((url,id)=>{
    const classes=new Set(['card-preview']);
    return {
      isConnected:true,dataset:{preview:url},classList:{contains:c=>classes.has(c),add:c=>classes.add(c)},
      closest:()=>({id:'n_'+id}),replaceChildren(child){this.child=child;}
    };
  });
  const queue=Previews.create({
    world:{querySelectorAll:()=>slots.filter(s=>s.isConnected)},nodes:()=>nodes,view:()=>view,
    viewport:()=>[800,600],busy:()=>moving,request:fn=>frames.push(fn),
    load:(url,signal)=>new Promise((resolve,reject)=>{
      loads.push({url,signal,reject,finish:()=>resolve({image:{cloneNode:()=>({url})},dispose:()=>disposed.push(url)})});
    })
  });
  const tick=async()=>{for (const fn of frames.splice(0)) fn();await Promise.resolve();};
  return {nodes,view,slots,loads,queue,disposed,tick,move:v=>{moving=v;}};
}

test('reserve media geometry before decode and keep video, compact and portrait bounds',()=>{
  assert.equal(Previews.height(328,false,{kind:'video',gen:{params:{ratio:'16:9'}}}),185);
  assert.equal(Previews.height(278,false,{kind:'image',gen:{params:{size:'1920x1080'}}}),156);
  assert.equal(Previews.height(278,false,{kind:'image'}),200);
  assert.equal(Previews.height(278,false,{kind:'video',gen:{params:{ratio:'9:16'}}}),228);
  assert.equal(Previews.height(128,true,{kind:'image'}),120);
});

test('visible cards precede chips and overscan, distant cards wait, at most three decodes',async()=>{
  const f=board(['far','fringe','center','right','next','chip']);
  f.nodes[0].x=2200; f.nodes[1].x=870; f.nodes[2].x=240; f.nodes[3].x=500;
  f.slots[5].classList.contains=()=>false;
  f.queue.refresh();await f.tick();
  assert.deepEqual(f.loads.map(v=>v.url),['center','next','right']);
  f.loads.forEach(t=>t.finish());await Promise.resolve();await f.tick();
  assert.deepEqual(f.loads.slice(3).map(t=>t.url),['chip','fringe']);
  f.view.x=-2000;
  f.queue.refresh();await f.tick();
  assert.equal(f.loads.at(-1).url,'far');
});

test('movement freezes launches and swaps, then only paints the new viewport',async()=>{
  const f=board(['old','new']);f.nodes[1].x=2000;
  f.queue.refresh();f.move(true);await f.tick();
  assert.equal(f.loads.length,0);
  f.move(false);f.queue.refresh();await f.tick();
  f.move(true);f.loads[0].finish();await Promise.resolve();await f.tick();
  assert.equal(f.slots[0].child,undefined);
  f.view.x=-1900;f.move(false);f.queue.refresh();await f.tick();
  assert.equal(f.slots[0].child,undefined);
  assert.equal(f.loads[1].url,'new');
  f.loads[1].finish();await Promise.resolve();await f.tick();
  assert.equal(f.slots[1].child.url,'new');
});

test('aliases share one decoded asset, with a bounded number of replacements per frame',async()=>{
  const f=board(Array(15).fill('same'));
  f.queue.refresh();await f.tick();
  assert.equal(f.loads.length,1);
  f.loads[0].finish();await Promise.resolve();
  for(const expected of [6,12,15]){
    await f.tick();
    assert.equal(f.slots.filter(s=>s.child).length,expected);
  }
  f.queue.reset();assert.deepEqual(f.disposed,['same']);
});

test('a stale response after switching boards cannot replace current content',async()=>{
  const f=board(['old']);f.queue.refresh();await f.tick();
  f.queue.reset();assert.equal(f.loads[0].signal.aborted,true);
  f.slots[0].dataset.preview='new';f.queue.refresh();await f.tick();
  f.loads[0].finish();f.loads[1].finish();await Promise.resolve();await f.tick();
  assert.deepEqual(f.disposed,['old']);
  assert.equal(f.slots[0].child.url,'new');
});

test('a failed poster leaves its placeholder and the remaining queue keeps moving',async()=>{
  const f=board(['broken','ok']);
  f.queue.refresh();await f.tick();
  f.loads[0].reject(Error('bad file'));f.loads[1].finish();await Promise.resolve();await f.tick();
  assert.ok(f.slots[0].classList.contains('unavailable'));
  assert.equal(f.slots[0].child,undefined);
  assert.equal(f.slots[1].child.url,'ok');
});

test('a late poster stays under a running hover video and survives stopping it',async()=>{
  const f=board(['sample.mp4']),slot=f.slots[0];
  const card={isConnected:true,matches:()=>true,querySelector:()=>slot};
  const video={
    style:{},play(){this.onplaying();return Promise.resolve();},
    pause(){this.paused=true;},remove(){this.parentNode=null;},removeAttribute(){},load(){}
  };
  slot.ownerDocument={createElement:()=>video};
  slot.append=child=>{child.parentNode=slot;};
  slot.querySelector=()=>null;
  slot.insertBefore=(image,element)=>{assert.equal(element,video);slot.poster=image;};
  f.queue.refresh();await f.tick();
  f.queue.hover(card,'sample.mp4');
  await new Promise(resolve=>setTimeout(resolve,180));
  assert.equal(video.style.opacity,'1');
  f.loads[0].finish();await Promise.resolve();await f.tick();
  assert.equal(video.parentNode,slot);
  f.queue.stopVideo();
  assert.equal(video.paused,true);
  assert.equal(video.parentNode,null);
  assert.equal(slot.poster.url,'sample.mp4');
});
