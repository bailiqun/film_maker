'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {historyStore,nodeKey,fileKey,snapshot,changes}=require('../document-history');
const {diff}=require('../app/document-history');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const write=async(file,data)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data);};
  return {root,store:historyStore(root,write),write};
}
test('document history preserves the original, deduplicates saves and survives reopen',async t=>{
  const {root,store,write}=await fixture(t);
  const file=path.join(root,'docs','剧本.md');
  await write(file,'第一幕');
  await store.saveFile(file,'第二幕','user');
  await store.saveFile(file,'第二幕','user');
  await store.saveFile(file,'第三幕','agent');
  const versions=await historyStore(root,write).read(fileKey(root,file));
  assert.deepEqual(versions.map(r=>r.text),['第一幕','第二幕','第三幕']);
  assert.deepEqual(versions.map(r=>r.actor),['baseline','user','agent']);
});
test('inline text, prompt and feedback are independent, layout is ignored and failed saves roll back',async t=>{
  const {store}=await fixture(t);
  const n={id:'a',kind:'text',text:'旧文',gen:{prompt:'旧提示'},notes:''};
  const project={nodes:[n]};
  const before=snapshot(project);
  n.x=12;assert.deepEqual(changes(before,project),[]);
  n.text='新文';n.gen.prompt='新提示';n.notes='重拍';
  const edits=changes(before,project);
  await assert.rejects(store.commit(edits,'user',async()=>{throw Error('write failed');}));
  assert.deepEqual(await store.read(nodeKey('a','text')),[]);
  await store.commit(edits,'user',async()=>{});
  for(const [field,value] of [['text','新文'],['prompt','新提示'],['notes','重拍']]){
    assert.equal((await store.read(nodeKey('a',field))).at(-1).text,value);
  }
});
test('diff shows changed Chinese characters, inserted and removed lines and emoji',()=>{
  const rows=diff('开场\n他慢慢走。\n结束','开场\n他快快走。\n🌧\n结束');
  assert.deepEqual(rows.map(r=>r.type),['same','del','ins','ins','same']);
  assert.equal(rows[1].spans.find(s=>s.type==='del').items.join(''),'慢慢');
  assert.equal(rows[2].spans.find(s=>s.type==='ins').items.join(''),'快快');
  assert.deepEqual(rows[3].spans[0].items,['🌧']);
  assert.equal(diff('第一行\n第二行','第一行')[1].left,2);
  assert.equal(diff('','')[0],undefined);
});
