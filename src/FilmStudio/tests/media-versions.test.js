'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const versions=require('../app/media-versions');

test('removing a version preserves the current selection and never recycles its number',()=>{
  const node={file:'5.png',versions:[1,2,3,4,5].map(v=>({v,file:v+'.png'}))};
  versions.remove(node,node.versions[2]);
  assert.equal(node.file,'5.png');
  assert.equal(versions.next(node),6);
  versions.remove(node,node.versions.at(-1));
  assert.equal(node.file,'4.png');
  assert.equal(versions.next(node),6);
  assert.deepEqual(node.versions.map(x=>x.v),[1,2,4]);
});

test('retain the original upload once and prevent removal of the last version',()=>{
  const node={file:'original.png'};
  versions.rememberOriginal(node);
  versions.rememberOriginal(node);
  assert.equal(node.versions.length,1);
  assert.equal(versions.remove(node,node.versions[0]),false);
  assert.equal(versions.next(node),2);
});

test('only keep receipt fields, distinguishing absent costs from a reported zero',()=>{
  assert.deepEqual(versions.receipt({taskId:null,data:{taskId:'t1',platformDeduction:'18.14',
    totalTokens:259194,files:[{fileURL:'do-not-save'}]}}),
    {taskId:'t1',platformDeduction:'18.14',totalTokens:259194});
  assert.deepEqual(versions.receipt({task_id:'t2',data:{platformDeduction:0}}),
    {taskId:'t2',platformDeduction:'0.00'});
  for(const value of [null,'','  ','free',false,'-0.01','1.005',Infinity]){
    assert.equal(versions.charge(versions.receipt({platformDeduction:value})),null);
  }
  assert.equal(versions.charge({source:'手动上传'}),0);
  assert.equal(versions.charge({localEdit:true}),0);
  assert.equal(versions.charge({source:'/tmp/unknown.mp4'}),null);
});

test('video totals survive switching and deleting takes, and deduplicate task IDs',()=>{
  const node={kind:'video',file:'2.mp4',versions:[
    {v:1,file:'1.mp4',taskId:'A',platformDeduction:'18.14',prompt:'private'},
    {v:2,file:'2.mp4',localEdit:true},
    {v:3,file:'3.mp4',taskId:'B',platformDeduction:0.1},
    {v:4,file:'4.mp4',taskId:'B',platformDeduction:'0.10'},
    {v:5,file:'5.mp4',taskId:'C',platformDeduction:'0.20'}
  ]};
  assert.deepEqual(versions.spending(node),{total:1844,missing:0});
  node.file='1.mp4';
  assert.equal(versions.display(versions.spending(node).total),'18.44');
  assert.ok(versions.remove(node,node.versions[0]));
  assert.deepEqual(node.removedVideoCharges,[{v:1,taskId:'A',platformDeduction:'18.14'}]);
  assert.deepEqual(versions.spending(JSON.parse(JSON.stringify(node))),{total:1844,missing:0});
});

test('partial and absent billing history never imply a free generation',()=>{
  const node={kind:'video',versions:[{v:1,file:'1.mp4'}]};
  assert.deepEqual(versions.spending(node),{total:null,missing:1});
  assert.equal(versions.display(null),'未记录');
  node.versions.push({v:2,file:'2.mp4',platformDeduction:'0.50'});
  assert.deepEqual(versions.spending(node),{total:50,missing:1});
  versions.remove(node,node.versions[0]);
  assert.deepEqual(versions.spending(node),{total:50,missing:1});
});
