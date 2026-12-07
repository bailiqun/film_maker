// Shared triangle geometry keeps both backends in the same world coordinate system.
async function startCanvasBackend({world, svg, stage, scene, view}) {
  const wgsl = `
    struct Camera { offset:vec2f, size:vec2f, scale:f32 }
    @group(0) @binding(0) var<uniform> cam:Camera;
    struct Out { @builtin(position) pos:vec4f, @location(0) color:vec4f }
    @vertex fn vs(@location(0) p:vec2f,@location(1) color:vec4f)->Out {
      let xy=(p*cam.scale+cam.offset)/cam.size;
      return Out(vec4f(xy*vec2f(2,-2)+vec2f(-1,1),0,1),color);
    }
    @fragment fn fs(v:Out)->@location(0) vec4f{return v.color;}`;
  async function webgpu(canvas, lost) {
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter) throw Error('WebGPU unavailable');
    const device=await adapter.requestDevice();
    try {
      const ctx=canvas.getContext('webgpu'),format=navigator.gpu.getPreferredCanvasFormat();
      ctx.configure({device,format,alphaMode:'premultiplied'});
      const mod=device.createShaderModule({code:wgsl});
      const pipe=await device.createRenderPipelineAsync({layout:'auto',multisample:{count:4},
        vertex:{module:mod,entryPoint:'vs',buffers:[{arrayStride:24,attributes:[
          {shaderLocation:0,offset:0,format:'float32x2'},{shaderLocation:1,offset:8,format:'float32x4'}]}]},
        fragment:{module:mod,entryPoint:'fs',targets:[{format,blend:{
          color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
          alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}}}]}});
      const uniform=device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      const bind=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniform}}]});
      let buffer, samples;
      device.lost.then(lost);
      device.addEventListener('uncapturederror',lost,{once:true});
      return {
        upload(data){buffer?.destroy();buffer=device.createBuffer({size:Math.max(24,data.byteLength),usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});if(data.length)device.queue.writeBuffer(buffer,0,data);},
        draw(camera,count){device.queue.writeBuffer(uniform,0,camera);
          if(!samples || samples.width!==canvas.width || samples.height!==canvas.height){
            samples?.destroy();
            samples=device.createTexture({size:[canvas.width,canvas.height],format,sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT});
          }
          const enc=device.createCommandEncoder(),pass=enc.beginRenderPass({colorAttachments:[{view:samples.createView(),resolveTarget:ctx.getCurrentTexture().createView(),loadOp:'clear',storeOp:'discard',clearValue:[0,0,0,0]}]});
          pass.setPipeline(pipe);pass.setBindGroup(0,bind);pass.setVertexBuffer(0,buffer);pass.draw(count);pass.end();device.queue.submit([enc.finish()]);},
        dispose(){device.destroy();}
      };
    } catch(e){device.destroy();throw e;}
  }
  function webgl(canvas,lost){
    const gl=canvas.getContext('webgl',{antialias:true,alpha:true,premultipliedAlpha:true});
    if(!gl) throw Error('WebGL unavailable');
    const program=gl.createProgram();
    for(const [type,src] of [[gl.VERTEX_SHADER,'attribute vec2 p;attribute vec4 color;uniform vec4 camera;uniform float scale;varying vec4 c;void main(){vec2 xy=(p*scale+camera.xy)/camera.zw;gl_Position=vec4(xy*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);c=color;}'],
      [gl.FRAGMENT_SHADER,'precision mediump float;varying vec4 c;void main(){gl_FragColor=c;}']]){
      const shader=gl.createShader(type);gl.shaderSource(shader,src);gl.compileShader(shader);
      gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
    for(const [name,size,offset] of [['p',2,0],['color',4,8]]){
      const loc=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,size,gl.FLOAT,false,24,offset);
    }
    gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    const cam=gl.getUniformLocation(program,'camera'),scale=gl.getUniformLocation(program,'scale');
    canvas.addEventListener('webglcontextlost',lost,{once:true});
    return {upload(data){gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);},
      draw(v,count){gl.viewport(0,0,canvas.width,canvas.height);gl.clear(gl.COLOR_BUFFER_BIT);gl.uniform4fv(cam,v.subarray(0,4));gl.uniform1f(scale,v[4]);gl.drawArrays(gl.TRIANGLES,0,count);},
      dispose(){gl.deleteBuffer(buf);gl.deleteProgram(program);}};
  }
  let active,canvas,dirty=true,frame=0,edgeCount=0,total=0;
  const colors={image:[.27,.45,.42,1],video:[.38,.32,.48,1],audio:[.29,.36,.51,1],text:[.46,.40,.29,1]};
  let cards=[];
  function rebuild(){
    const {nodes,edges,width,height,port}=scene(), vertices=[];
    const quad=(a,b,c,d,color)=>{for(const p of [a,b,c,a,c,d])vertices.push(...p,...color);};
    const groups=new Set(nodes.filter(n=>n.kind==='group').map(n=>n.id));
    for(const g of nodes){
      if(g.kind!=='group'||groups.has(g.parentGroup))continue;
      const w=g.w||600,h=g.h||400,r=Math.min(26,w/2,h/2),cx=g.x+w/2,cy=g.y+h/2;
      const ring=[];
      for(const [ox,oy,start] of [[w-r,r,-90],[w-r,h-r,0],[r,h-r,90],[r,r,180]]){
        for(let i=0;i<=6;i++){
          const angle=(start+15*i)*Math.PI/180;
          ring.push([g.x+ox+r*Math.cos(angle),g.y+oy+r*Math.sin(angle)]);
        }
      }
      for(let i=0;i<ring.length;i++)for(const point of [[cx,cy],ring[i],ring[(i+1)%ring.length]])vertices.push(...point,.137,.137,.137,1);
    }
    for(const {from,to,path} of edges){
      const x=from.x+width(from),y=from.y+port,end=to.x,ey=to.y+port,bend=Math.max(60,Math.abs(end-x)/2);
      const flags=path.classList;
      const color=flags.contains('sel')?[1,1,1,1]:flags.contains('hl')?[.95,.66,.23,1]:[1,1,1,flags.contains('dim')?.04:.16];
      const radius=color[3]===1?1:.75;
      // Target a fraction of a device pixel even at the editor's maximum zoom.
      const tolerance=.45/(2.5*devicePixelRatio);
      let left=[x,y+radius],right=[x,y-radius];
      function stroke(ax,ay,bx,by,cx,cy,dx,dy,depth){
        const vx=dx-ax,vy=dy-ay,len2=vx*vx+vy*vy;
        function distance(px,py){
          const t=len2 ? Math.max(0,Math.min(1,((px-ax)*vx+(py-ay)*vy)/len2)) : 0;
          return Math.hypot(px-ax-t*vx,py-ay-t*vy);
        }
        if(depth<12 && Math.max(distance(bx,by),distance(cx,cy))>tolerance){
          const abx=(ax+bx)/2,aby=(ay+by)/2,bcx=(bx+cx)/2,bcy=(by+cy)/2;
          const cdx=(cx+dx)/2,cdy=(cy+dy)/2;
          const ex=(abx+bcx)/2,ey=(aby+bcy)/2,fx=(bcx+cdx)/2,fy=(bcy+cdy)/2;
          const mx=(ex+fx)/2,my=(ey+fy)/2;
          stroke(ax,ay,abx,aby,ex,ey,mx,my,depth+1);
          stroke(mx,my,fx,fy,cdx,cdy,dx,dy,depth+1);
          return;
        }
        const tx=dx-cx,ty=dy-cy,length=Math.hypot(tx,ty)||1;
        const ox=-ty*radius/length,oy=tx*radius/length;
        const nextLeft=[dx+ox,dy+oy],nextRight=[dx-ox,dy-oy];
        quad(left,nextLeft,nextRight,right,color);
        left=nextLeft;right=nextRight;
      }
      stroke(x,y,x+bend,y,end-bend,ey,end,ey,0);
    }
    edgeCount=vertices.length/6;
    cards=[];
    for(const n of nodes){
      if(n.kind==='group')continue;
      const x=n.x,y=n.y,right=x+width(n),bottom=y+height(n);
      const el=document.getElementById('n_'+n.id);
      if(el)cards.push({el,x,y,right,bottom,compact:el.classList.contains('gpu-compact'),hidden:el.classList.contains('gpu-offscreen'),media:el.querySelector('video[preload=none],audio[preload=none]')});
      const color=colors[n.kind]||colors.text;
      quad([x,y],[right,y],[right,bottom],[x,bottom],el?.classList.contains('dim')?[...color.slice(0,3),.3]:color);
    }
    total=vertices.length/6;active.upload(new Float32Array(vertices));dirty=false;
  }
  function render(){
    frame=0;if(!active)return;
    try {
      const {x,y,k}=view(),w=stage.clientWidth,h=stage.clientHeight;
      if(!w||!h)return;
      const overview=k<.18;
      stage.classList.toggle('gpu-overview',overview);
      canvas.style.width=w+'px';canvas.style.height=h+'px';
      const pw=Math.round(w*devicePixelRatio),ph=Math.round(h*devicePixelRatio);
      if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;}
      if(dirty)rebuild();
      const margin=180;
      for(const card of cards){
        const outside=cards.length>=500 && (card.right*k+x < -margin || card.x*k+x > w+margin || card.bottom*k+y < -margin || card.y*k+y > h+margin);
        const compact=cards.length>=500 && (outside || overview);
        if(!compact && card.media){card.media.preload='metadata';card.media=null;}
        if(compact!==card.compact){
          if(compact)card.el.style.setProperty('--gpu-height',(card.bottom-card.y)+'px');
          card.el.classList.toggle('gpu-compact',compact);card.compact=compact;
        }
        if(card.hidden!==outside){card.el.classList.toggle('gpu-offscreen',outside);card.hidden=outside;}
      }
      active.draw(new Float32Array([x,y,w,h,k,0,0,0]),overview?total:edgeCount);
    }catch(error){console.warn('Canvas renderer',error);fallback();}
  }
  function schedule(change=false){dirty ||= change;if(active&&!frame)frame=requestAnimationFrame(render);}
  let next=0;
  async function fallback(){
    const old=active;active=null;old?.dispose();canvas?.remove();
    delete stage.dataset.renderer;stage.classList.remove('gpu-overview');
    while(next<2){
      const index=next++,candidate=document.createElement('canvas');
      candidate.className='scene-gpu';candidate.setAttribute('aria-hidden','true');
      try{
        const lost=()=>{if(canvas===candidate&&active)fallback();};
        const backend=await [webgpu,webgl][index](candidate,lost);
        canvas=candidate;active=backend;stage.insertBefore(canvas,world);
        stage.dataset.renderer=index?'webgl':'webgpu';schedule(true);return;
      }catch(error){console.debug('Canvas backend unavailable',error);}
    }
    stage.dataset.gpuUnavailable='true';
    for(const media of world.querySelectorAll('video[preload=none],audio[preload=none]'))media.preload='metadata';
  }
  await fallback();
  return schedule;
}
