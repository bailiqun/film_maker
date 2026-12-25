const test=require('node:test');
const assert=require('node:assert/strict');
const {selectSide,magneticPlan,groupPlan,removeSelection,applyTrim,trimRange,snapDrop,snapTrim}=require('../app/cut-model');
const shot=(at,lane='main')=>({at,start:0,end:2,lane,uid:lane+at});

test('direction tools include the anchor, exclude locked lanes, and keep simultaneous takes',()=>{
  const a=shot(0),b=shot(2),c=shot(4),d=shot(2,'voice'),all=[a,b,c,d];
  assert.deepEqual(selectSide(all,b,'left'),[a,b,d]);
  assert.deepEqual(selectSide(all,b,'right',{voice:true}),[b,c]);
});
test('free trim leaves a gap and cannot extend before timeline zero',()=>{
  const a=shot(0),b=shot(2);
  applyTrim([a,b],a,trimRange(a,true,.5,30,3,false),false);
  assert.equal(a.at,.5);assert.equal(b.at,2);
  assert.equal(trimRange({...a,at:0},true,-.5,30,3,false).at,0);
});
test('magnet closes removed time on main only and preserves existing gaps',()=>{
  const a=shot(0),b=shot(3),c=shot(5),audio=shot(5,'voice');
  const kept=removeSelection([a,b,c,audio],[a,b],true);
  assert.deepEqual(kept.map(x=>x.at),[1,5]);
  assert.equal(removeSelection([a,b],[a],false)[0].at,3);
});
test('magnetic drag reorders main and insert pushes followers',()=>{
  const a=shot(0),b=shot(2),c=shot(4),x=shot(8);
  const move=magneticPlan([a,b,c],a,5.2);
  assert.equal(move.dest,4);assert.equal(move.moves.get(b),0);
  const insert=magneticPlan([a,b,c],x,2.1);
  assert.equal(insert.dest,2);assert.equal(insert.moves.get(c),6);
});
test('group drag clamps the entire group at zero and blocks collisions',()=>{
  const a=shot(1),b=shot(2,'voice'),other=shot(5,'voice');
  const moved=groupPlan([a,b,other],[a,b],b,0);
  assert.deepEqual([...moved.moves.values()],[0,1]);
  assert.equal(groupPlan([a,b,other],[a,b],a,3).blocked,true);
});
test('markers participate in snap for dragging and trimming',()=>{
  const a=shot(0);
  assert.equal(snapDrop([a],a,'main',3.06,100,30,[3]).at,3);
  assert.equal(snapTrim([a],a,{...a,end:1.44},false,100,30,2,false,[1.5]).end,1.5);
});
