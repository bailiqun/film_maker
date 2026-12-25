const test=require('node:test');
const assert=require('node:assert/strict');
const html=require('node:fs').readFileSync(require.resolve('../app/index.html'),'utf8');
const displayPrompt=require('node:vm').runInNewContext('('+html.match(/function displayPrompt\(n\) \{[^]+?\n\}/)[0]+')');

test('switching versions reads the matching snapshot even with an unbound latest prompt',()=>{
  const versions=['first','second','third'].map((prompt,i)=>({file:i+'.mp4',prompt}));
  const n={gen:{prompt:'third'},versions};
  for(const i of [2,1,0,1,2]){
    n.file=versions[i].file;
    assert.equal(displayPrompt(n),versions[i].prompt);
  }
  assert.equal(n.gen.prompt,'third');
});
test('draft is file-specific, missing snapshots never borrow another prompt',()=>{
  const n={gen:{prompt:'draft',promptFile:'a'},versions:[{file:'a',prompt:'original'},{file:'b',prompt:'other'},{file:'c'}]};
  n.file='a';assert.equal(displayPrompt(n),'draft');
  n.file='b';assert.equal(displayPrompt(n),'other');
  n.file='c';assert.equal(displayPrompt(n),'');
  n.file='a';n.gen.prompt='';assert.equal(displayPrompt(n),'');
  assert.equal(displayPrompt({gen:{prompt:'new'}}),'new');
});
