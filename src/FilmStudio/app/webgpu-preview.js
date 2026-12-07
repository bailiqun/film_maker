const canvas = document.querySelector('canvas');
const status = document.querySelector('#status');
const params = new URLSearchParams(location.search);
const colors = {group:[.13,.14,.17], image:[.27,.45,.42], video:[.38,.32,.48], audio:[.29,.36,.51], text:[.46,.40,.29]};
const shader = `
struct Camera { offset:vec2f, size:vec2f, scale:f32 }
@group(0) @binding(0) var<uniform> cam: Camera;
struct Vertex { @builtin(position) position:vec4f, @location(0) color:vec3f }
@vertex fn vs(@location(0) point:vec2f,@location(1) color:vec3f)->Vertex {
  let pixel=point*cam.scale+cam.offset;
  return Vertex(vec4f(pixel/cam.size*vec2f(2,-2)+vec2f(-1,1),0,1),color);
}
@fragment fn fs(v:Vertex)->@location(0) vec4f { return vec4f(v.color,1); }`;

function geometry(original, limit) {
  const nodes=[], groups=[], lines=[], cards=[];
  let count=0, edges=0;
  if (!original.some(n=>n.kind!=='group')) throw Error('项目没有内容节点');
  for(let i=0; count<limit; i++){
    const batch=new Map();
    for(const item of original){
      if(item.kind!=='group' && count>=limit) continue;
      const n={...item,x:item.x+(i%5)*22000,y:item.y+Math.floor(i/5)*20000};
      batch.set(n.id,n);
      nodes.push(n);
      if(n.kind!=='group') count++;
      const w=n.w || (n.kind==='video' && !n.sourceId ? 320 : 280), h=n.h || 170;
      const color=colors[n.kind] || colors.text;
      const target=n.kind==='group'?groups:cards;
      for(const [dx,dy] of [[0,0],[1,0],[0,1],[0,1],[1,0],[1,1]]) target.push(n.x+dx*w,n.y+dy*h,...color);
    }
    const aliases=new Map();
    for(const n of batch.values()) if(n.sourceId) aliases.set(n.parentGroup+'|'+n.sourceId,n);
    for(const n of batch.values()) for(const ref of n.refs||[]){
      const from=aliases.get(n.parentGroup+'|'+ref.id) || batch.get(ref.id);
      if(!from) continue;
      const x=from.x+(from.w || (from.kind==='video' && !from.sourceId ? 320 : 280)), y=from.y+22;
      const end=n.x, ey=n.y+22, bend=Math.max(60,Math.abs(end-x)/2);
      let px=x,py=y;
      for(let step=1;step<=12;step++){
        const t=step/12,u=1-t;
        const nx=u*u*u*x+3*u*u*t*(x+bend)+3*u*t*t*(end-bend)+t*t*t*end;
        const ny=u*u*(1+2*t)*y+t*t*(3-2*t)*ey;
        lines.push(px,py,.40,.42,.46,nx,ny,.40,.42,.46);
        px=nx;py=ny;
      }
      edges++;
    }
  }
  return {nodes,count,edges,groups,lines,cards};
}

async function run(){
  const adapter=await navigator.gpu?.requestAdapter();
  if(!adapter) throw Error('此浏览器没有可用的 WebGPU 适配器');
  const device=await adapter.requestDevice();
  device.addEventListener('uncapturederror',e=>status.textContent=e.error.message);
  device.lost.then(info=>status.textContent='GPU 设备断开 '+info.message);
  const project=params.get('project') || 'mom-have-a-taste';
  const response=await fetch('/api/projects/'+encodeURIComponent(project));
  if(!response.ok) throw Error('工程读取失败');
  const original=(await response.json()).project.nodes;
  const limit=Number(params.get('count') || original.filter(n=>n.kind!=='group').length);
  if(!Number.isSafeInteger(limit)||limit<1||limit>10000) throw Error('节点数须在 1 至 10000 之间');
  const g=geometry(original,limit);
  const ctx=canvas.getContext('webgpu'), format=navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({device,format,alphaMode:'opaque'});
  const module=device.createShaderModule({code:shader});
  const camera=device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const layout=device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.VERTEX,buffer:{type:'uniform'}}]});
  const bind=device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:camera}}]});
  const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  function pipeline(topology){return device.createRenderPipeline({layout:pipelineLayout,
    vertex:{module,entryPoint:'vs',buffers:[{arrayStride:20,attributes:[{shaderLocation:0,offset:0,format:'float32x2'},{shaderLocation:1,offset:8,format:'float32x3'}]}]},
    fragment:{module,entryPoint:'fs',targets:[{format}]},primitive:{topology}});}
  const triangles=pipeline('triangle-list'),lines=pipeline('line-list');
  const batches=[[g.groups,triangles],[g.lines,lines],[g.cards,triangles]].filter(([a])=>a.length).map(([a,p])=>{
    const buffer=device.createBuffer({size:a.length*4,usage:GPUBufferUsage.VERTEX,mappedAtCreation:true});
    new Float32Array(buffer.getMappedRange()).set(a);buffer.unmap();
    return {buffer,p,count:a.length/5};
  });
  let x=0,y=0,k=1,pending=false;
  function draw(){
    pending=false;
    const w=canvas.clientWidth,h=canvas.clientHeight;
    const width=Math.round(w*devicePixelRatio),height=Math.round(h*devicePixelRatio);
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    device.queue.writeBuffer(camera,0,new Float32Array([x,y,w,h,k,0,0,0]));
    const encoder=device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:ctx.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:{r:.045,g:.047,b:.057,a:1}}]});
    pass.setBindGroup(0,bind);
    for(const batch of batches){pass.setPipeline(batch.p);pass.setVertexBuffer(0,batch.buffer);pass.draw(batch.count);}
    pass.end();device.queue.submit([encoder.finish()]);
  }
  function schedule(){if(!pending){pending=true;requestAnimationFrame(draw);}}
  document.querySelector('#fit').onclick=()=>{
    const left=Math.min(...g.nodes.map(n=>n.x)),top=Math.min(...g.nodes.map(n=>n.y));
    const right=Math.max(...g.nodes.map(n=>n.x+(n.w||320))),bottom=Math.max(...g.nodes.map(n=>n.y+(n.h||170)));
    k=Math.min((innerWidth-64)/(right-left),(innerHeight-96)/(bottom-top));
    x=(innerWidth-(right-left)*k)/2-left*k;y=(innerHeight-(bottom-top)*k)/2-top*k;schedule();
  };
  document.querySelector('#detail').onclick=()=>{
    const n=g.nodes.find(n=>n.kind!=='group');k=.65;x=400-n.x*k;y=300-n.y*k;schedule();
  };
  canvas.onwheel=e=>{
    e.preventDefault();
    if(e.ctrlKey||e.metaKey){const next=Math.min(3,Math.max(.001,k*Math.exp(-e.deltaY*.003)));
      x=e.clientX-(e.clientX-x)*next/k;y=e.clientY-(e.clientY-y)*next/k;k=next;
    }else{x-=e.deltaX;y-=e.deltaY;}
    schedule();
  };
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId)){x+=e.movementX;y+=e.movementY;schedule();}};
  window.addEventListener('resize',schedule);
  document.querySelector('#fit').click();
  status.textContent='WebGPU · '+g.count+' 个内容节点 · '+g.edges+' 条连线';
}
run().catch(e=>status.textContent=e.message);
