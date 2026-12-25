// Decode the browser's native recording into a seekable mono WAV. WebM
// recordings may not have a finite duration until remuxed.
(function(root){
  async function wav(blob){
    const ctx=new AudioContext();
    try{
      const audio=await ctx.decodeAudioData(await blob.arrayBuffer());
      const count=audio.length,rate=audio.sampleRate;
      const bytes=new ArrayBuffer(44+count*2),data=new DataView(bytes);
      const text=(at,s)=>{for(let i=0;i<s.length;i++)data.setUint8(at+i,s.charCodeAt(i));};
      const u16=(at,v)=>data.setUint16(at,v,true),u32=(at,v)=>data.setUint32(at,v,true);
      text(0,'RIFF');u32(4,bytes.byteLength-8);text(8,'WAVEfmt ');u32(16,16);
      u16(20,1);u16(22,1);u32(24,rate);u32(28,2*rate);u16(32,2);u16(34,16);
      text(36,'data');u32(40,count*2);
      const channel=audio.getChannelData(0);
      for(let i=0;i<count;i++)data.setInt16(44+2*i,Math.max(-1,Math.min(1,channel[i]))*32767,true);
      const peaks=[];
      for(let start=0;start<count;start+=rate/50){
        let peak=0;
        for(let i=Math.floor(start);i<Math.min(count,start+rate/50);i++)peak=Math.max(peak,Math.abs(channel[i]));
        peaks.push(Math.min(255,Math.round(peak*255)));
      }
      const file=new File([bytes],'录音-'+Date.now()+'.wav',{type:'audio/wav'});
      return {file,peaks};
    }finally{await ctx.close();}
  }
  root.CutRecord=async function(signal,onStart){
    if(!navigator.mediaDevices?.getUserMedia||!root.MediaRecorder)throw Error('请使用支持麦克风的浏览器打开本地创作台');
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    try{
      if(signal.aborted)return;
      const recorder=new MediaRecorder(stream),chunks=[];
      const result=new Promise((resolve,reject)=>{
        recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
        recorder.onerror=e=>reject(e.error||Error('录音中断'));
        recorder.onstop=resolve;
      });
      const stop=()=>{if(recorder.state!=='inactive')recorder.stop();};
      signal.addEventListener('abort',stop,{once:true});
      recorder.start(500);onStart(stop);
      await result;
      if(!signal.aborted)return wav(new Blob(chunks,{type:recorder.mimeType}));
    }finally{for(const track of stream.getTracks())track.stop();}
  };
})(globalThis);
