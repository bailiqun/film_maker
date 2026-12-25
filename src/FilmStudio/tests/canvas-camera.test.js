'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const Camera = require('../app/canvas-camera');

function rig(reduced = false) {
  const view = {x:65,y:-50,k:.25};
  let t=0, draws=0, id=0;
  const pending=new Map();
  const cam=Camera.create({view:()=>view, paint:()=>draws++, reduced:()=>reduced, now:()=>t,
    request(cb){pending.set(++id,cb);return id;}, cancel:id=>pending.delete(id)});
  function tick(){
    t+=16;
    const jobs=[...pending.values()];
    pending.clear();
    for(const cb of jobs)cb(t);
  }
  return {cam,view,tick,draws:()=>draws,pending};
}
const near = (a,b)=>assert.ok(Math.abs(a-b)<1e-7, a+' vs '+b);

test('one camera paint per frame retains every wheel delta',()=>{
  const {cam,view,tick,draws,pending}=rig();
  for(let i=0;i<25;i++)cam.pan(4,2);
  assert.equal(pending.size,1);
  tick();
  assert.equal(draws(),1);
  assert.deepEqual(view,{x:-35,y:-100,k:.25});
  assert.equal(pending.size,0);
});

test('wheel zoom anchors the same world point throughout easing and direction changes',()=>{
  const {cam,view,tick,pending}=rig();
  const anchor=[(530-view.x)/view.k,(300-view.y)/view.k];
  for(const factor of [1.35,1.35,1/1.35]){
    cam.zoomAt(530,300,factor,30);
    tick();
    near((530-view.x)/view.k,anchor[0]);
    near((300-view.y)/view.k,anchor[1]);
  }
  for(let i=0;i<32;i++)tick();
  assert.equal(pending.size,0);
  near(view.k,.25*1.35);
});

test('mixed inputs and moving centres compound on the target, not the prior frame',()=>{
  const {cam,view,tick}=rig();
  cam.pan(5,8);
  cam.zoomAt(500,300,1.5,30);
  cam.zoomAt(800,420,1.2);
  tick();
  near(view.k,.45);
  near(view.x,800-(800-(500-(500-60)*1.5))*1.2);
  near(view.y,420-(420-(300-(300+58)*1.5))*1.2);
});

test('release flushes the last drag position, cancelled frames cannot move the next project',()=>{
  const {cam,view,tick,draws}=rig();
  for(let x=0;x<35;x++)cam.go({x,y:68,k:.25});
  cam.flush();
  assert.equal(view.x,34);
  cam.pan(25,18);
  cam.stop();
  tick();
  assert.equal(draws(),1);
  assert.equal(view.x,34);
});

test('zoom respects limits and reduced motion without an easing tail',()=>{
  const {cam,view,tick,pending}=rig(true);
  cam.zoomAt(640,400,100,32);
  tick();
  assert.equal(view.k,2.5);
  assert.equal(pending.size,0);
  cam.zoomAt(640,400,0,32);
  tick();
  assert.equal(view.k,.08);
  near((640-view.x)/view.k,(640-65)/.25);
  near((400-view.y)/view.k,(400+50)/.25);
});
