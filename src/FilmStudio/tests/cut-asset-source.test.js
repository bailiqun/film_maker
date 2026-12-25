const test=require('node:test');
const assert=require('node:assert/strict');
const {assetSource}=require('../app/cut-model');

test('classify the current take rather than the generation settings or other takes',()=>{
  const uploaded='assets/uploads/paste.png',generated='assets/gen/new.png';
  const node={gen:{tool:'image',model:'test'},versions:[
    {file:generated,source:'mymcp:image',model:'test'},
    {file:uploaded,source:'手动上传'}
  ]};
  assert.equal(assetSource({...node,file:uploaded}),'imported');
  assert.equal(assetSource({...node,file:generated}),'generated');
  assert.equal(assetSource({file:'assets/uploads/copied.mp4',versions:[{file:'assets/uploads/copied.mp4',model:'test'}]}),'imported');
});
test('manual edits in gen stay in imports and older project files remain accessible',()=>{
  const file='assets/gen/cut.mp4';
  assert.equal(assetSource({file,versions:[{file,localEdit:true}]}),'imported');
  assert.equal(assetSource({file,versions:[{file,source:'手动上传'}]}),'imported');
  assert.equal(assetSource({file}),'generated');
  assert.equal(assetSource({file:'assets/ref.mov'}),'imported');
  assert.equal(assetSource({file:'voice.wav',versions:[{file:'voice.wav',taskId:'123'}]}),'generated');
});
