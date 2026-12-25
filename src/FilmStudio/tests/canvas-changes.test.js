'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {diff} = require('../app/canvas-changes');

test('reflow, group edits, deletions and default metadata do not notify', () => {
  const before = [
    {id:'actor', kind:'image', parentGroup:'a', x:8, y:10, w:220, h:100},
    {id:'a', kind:'group', title:'人物'}, {id:'removed', kind:'image'}
  ];
  const after = [
    {id:'a', kind:'group', title:'演员'}, {id:'b', kind:'group', title:'参考'},
    {id:'actor', kind:'image', parentGroup:'b', layoutRow:2, x:300, y:80, w:160, h:200,
      generatedLayout:{x:300,y:80}, updated:'today', status:'draft', refs:[], versions:[], tags:[]}
  ];
  assert.deepEqual(diff(before, after), []);
});

test('nested key ordering is silent while array order and prompt edits count', () => {
  const old = {id:'shot', kind:'video', gen:{params:{duration:5, ratio:'16:9'},prompt:'晨曦'},
    refs:[{id:'a',role:'演员'},{id:'b'}],versions:[{v:1,file:'1.mp4'},{v:2,file:'2.mp4'}]};
  const next = {...old, gen:{prompt:'晨曦',params:{ratio:'16:9',duration:5}},
    refs:[{role:'演员',id:'a'},{id:'b'}]};
  assert.deepEqual(diff([old], [next]), []);
  for (const edit of [{gen:{...next.gen,prompt:'日落'}}, {refs:[...next.refs].reverse()},
    {versions:[...next.versions].reverse()}]) {
    assert.deepEqual(diff([old], [{...next,...edit}]), [['shot','已更新']]);
  }
});

test('notifications keep next-node order and collapse new references into their new source', () => {
  const alias = {id:'alias',kind:'image',sourceId:'face'};
  const source = {id:'face',kind:'image',file:'portrait.png'};
  const doc = {id:'doc',kind:'text',text:'剧本'};
  const next = [alias, {...doc,text:'修订'}, source, {...alias,id:'alias2'}, {id:'sound',kind:'audio'}];
  assert.deepEqual(diff([doc], next), [['doc','已更新'], ['face','新增'], ['sound','新增']]);
  assert.deepEqual(diff([source], [alias,source]), [['alias','新增']]);
  assert.deepEqual(diff([source,alias], [alias,{...source,file:'final.png'}]), [['face','已更新']]);
});

test('only reference-only edits report every affected shot location', () => {
  const source = {id:'face',kind:'image',title:'定妆'};
  const alias = {id:'alias',kind:'image',sourceId:'face'};
  const refs = [{...alias,title:'演员'}, {...alias,id:'second',parentGroup:'shot2'}];
  const before = [source, alias];
  assert.deepEqual(diff(before,[...refs,source]), [['alias','已更新'],['second','新增']]);
  assert.deepEqual(diff(before,[...refs,{...source,title:'新定妆'}]), [['face','已更新']]);
});

test('each meaningful card field can trigger an update', () => {
  const n = {id:'a',kind:'image'};
  for (const [field,value] of Object.entries({kind:'video',title:'定妆',file:'2.png',status:'review',
    sourceId:'b',text:'记录',notes:'补拍',tags:['候选'],gen:{prompt:'人物'},refs:[{id:'b'}],versions:[{v:1}]})) {
    assert.deepEqual(diff([n], [{...n,[field]:value}]), [['a','已更新']],field);
  }
});
