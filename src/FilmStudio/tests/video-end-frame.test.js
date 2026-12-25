const test=require('node:test'),assert=require('node:assert/strict');
const install=require('../app/video-end-frame');
function player(last=12){
  const listeners={};
  const video={duration:12.064,currentTime:12.064,currentSrc:'shot.mp4',ended:true,paused:true,videoWidth:1280,readyState:4,matches:()=>true};
  const ctx={clearRect(){},drawImage(){},getImageData(){return {data:[video.currentTime<last?88:0,0,0,255]};}};
  install({createElement:()=>({getContext:()=>ctx}),addEventListener:(event,fn)=>listeners[event]=fn});
  const fire=name=>listeners[name]({target:video});
  fire('ended');
  for(let i=0;i<35;i++){const at=video.currentTime;fire('seeked');if(at===video.currentTime)break;}
  return {video,fire};
}
test('24 fps black tail with audio padding holds the last visible frame and replays from zero',()=>{
  const {video,fire}=player();
  assert.ok(video.currentTime>=12-1/24&&video.currentTime<12);
  fire('play');assert.equal(video.currentTime,0);
});
test('normal last frame and manual seeking are preserved',()=>{
  const {video,fire}=player(13);
  assert.ok(video.currentTime>12.06);
  video.currentTime=5;fire('seeked');fire('play');assert.equal(video.currentTime,5);
});
test('switching source clears replay state, black video cannot loop forever',()=>{
  const {video,fire}=player(0);assert.ok(video.currentTime>11.5);
  const at=video.currentTime;fire('emptied');fire('play');assert.equal(video.currentTime,at);
});
