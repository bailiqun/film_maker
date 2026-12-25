const test=require('node:test');
const assert=require('node:assert/strict');
const sizes=require('../app/image-sizes');
const {takeOutputSize}=require('../image-output');

test('图片输出尺寸跟随比例，内部输出参数不会发送到模型',()=>{
  for(const ratio of sizes.ratios) for(const key of ['720p','1080p']){
    const p=sizes.params({seed:13,ratio:'1:1'},ratio,key);
    assert.equal(sizes.current(p),key);
    const [w,h]=takeOutputSize(p).split('x').map(Number);
    const [a,b]=ratio.split(':').map(Number);
    assert.equal(w*b,h*a);
    assert.equal(Math.min(w,h),parseInt(key));
    assert.deepEqual(p,{seed:13,size:'2K',aspect_ratio:ratio});
  }
});
test('切回原生档清除缩放，拒绝尺寸冲突',()=>{
  assert.deepEqual(sizes.tiers({}),['2K','3K','4K']);
  assert.deepEqual(sizes.tiers({model:'seedream-5.5'}),['1K','1.5K','2K']);
  const p=sizes.params({size:'3200x1600'},'16:9','1080p');
  assert.deepEqual(sizes.params(p,'9:16','3K'),{size:'3K',aspect_ratio:'9:16'});
  assert.throws(()=>takeOutputSize({...p,aspect_ratio:'1:1'}));
});
