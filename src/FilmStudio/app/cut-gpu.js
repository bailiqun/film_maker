// Top-left source coordinates for both DOM images and FFmpeg RGBA buffers.
// Render premultiplied samples, then return straight alpha to the compositor.
(function(root){
  const vertex=`#version 300 es
  out vec2 uv;
  void main(){
    vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
    uv=vec2(p.x,1.-p.y);
    gl_Position=vec4(p*2.-1.,0.,1.);
  }`;
  const fragment=`#version 300 es
  precision highp float;
  in vec2 uv;
  out vec4 result;
  uniform sampler2D a,b;
  uniform float t,k,aspect;
  vec4 sampleAt(sampler2D tex,vec2 p){
    vec4 c=texture(tex,p);
    return vec4(c.rgb*c.a,c.a);
  }
  vec4 blendAt(vec2 p,float f){return mix(sampleAt(a,p),sampleAt(b,p),f);}
  vec4 effect(){
    float f=smoothstep(0.,1.,t), pulse=4.*f*(1.-f);
    vec2 scale=vec2(aspect,1.), d=(uv-.5)*scale;
    float r=length(d), radius=length(scale)*.5;
    vec4 c=vec4(0.);
    #if defined(FX_zoom) || defined(FX_spin) || defined(FX_whip)
      for(int i=0;i<11;i++){
        float u=clamp(f+(float(i)-5.)*.018*pulse,0.,1.);
        #ifdef FX_zoom
          float x=k>0.?u:1.-u;
          vec2 p=(uv-.5)*(1.-abs(k)*x*x)+.5;
          vec2 q=(uv-.5)*(1.+abs(k)*(1.-x)*(1.-x))+.5;
          c+=mix(sampleAt(a,k>0.?p:q),sampleAt(b,k>0.?q:p),smoothstep(.28,.72,u));
        #elif defined(FX_spin)
          float angle=k*(u-step(.5,u));
          mat2 m=mat2(cos(angle),-sin(angle),sin(angle),cos(angle));
          c+=blendAt(.5+(m*d)/scale*(1.-.26*pulse),smoothstep(.36,.64,u));
        #else
          vec2 axis=vec2(1.-k,k);
          vec2 p=uv+axis*u;
          c+=dot(p,axis)<1.?sampleAt(a,p):sampleAt(b,p-axis);
        #endif
      }
      return c/11.;
    #elif defined(FX_haze)
      for(int i=0;i<22;i++){
        float x=float(i)*2.39996;
        c+=blendAt(uv+vec2(cos(x),sin(x))*sqrt(float(i)/22.)*k*pulse/scale,f);
      }
      c/=22.;
      if(k>.08)c.rgb+=vec3(.52,.39,.26)*pulse*c.a;
      return c;
    #elif defined(FX_flare)
      c=blendAt(uv,smoothstep(.25,.75,f));
      float x=uv.x+.21*uv.y-1.9*f+.34;
      c.rgb+=k*pulse*c.a*(vec3(.87,.27,.04)+vec3(.8,.8,.53)*exp(-12.*x*x));
      return c;
    #elif defined(FX_iris)
      float x=mix(-k,radius+k,f);
      return blendAt(uv,1.-smoothstep(x-k,x+k,r));
    #elif defined(FX_slant)
      float x=mix(-k,1.35+k,f);
      return blendAt(uv,1.-smoothstep(x-k,x+k,uv.x+.35*uv.y));
    #elif defined(FX_blinds)
      float x=fract(uv.x*k)*.72+uv.x*.28;
      return blendAt(uv,smoothstep(x-.015,x+.015,1.04*f-.02));
    #elif defined(FX_ripple)
      float x=r/radius-1.4*f+.2;
      vec2 delta=d/max(.001,r)*sin(x*32.)*exp(-12.*x*x)*k*pulse;
      return blendAt(uv+delta/scale,1.-smoothstep(-.2,.2,x));
    #else
      vec2 p=uv;
      #ifdef FX_signal
        float seed=floor(uv.y*36.)+floor(t*17.)*53.;
        float noise=fract(sin(seed*12.89)*43758.5);
        p.x+=step(.58,noise)*(noise-.79)*5.*pulse*k;
      #endif
      vec2 offset=vec2(min(.052,k)*pulse,0.);
      c=blendAt(p,f);
      c.r=blendAt(p+offset,f).r;c.b=blendAt(p-offset,f).b;
      return c;
    #endif
  }
  void main(){
    vec4 c=t<=0.?sampleAt(a,uv):t>=1.?sampleAt(b,uv):effect();
    result=vec4(c.rgb/max(.00001,c.a),c.a);
  }`;
  function create(canvas){
    const gl=canvas.getContext('webgl2',{premultipliedAlpha:false,antialias:false,depth:false,preserveDrawingBuffer:true});
    if(!gl)throw Error('WebGL 2 不可用');
    const programs=new Map();
    const textures=[0,1].map(()=>gl.createTexture());
    function compile(kind,src){
      const shader=gl.createShader(kind);
      gl.shaderSource(shader,src);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
      return shader;
    }
    function program(op){
      if(programs.has(op))return programs.get(op);
      if(!/^[a-z]+$/.test(op))throw Error('无效转场算子');
      const p=gl.createProgram();
      for(const shader of [compile(gl.VERTEX_SHADER,vertex),compile(gl.FRAGMENT_SHADER,fragment.replace('#version 300 es','#version 300 es\n#define FX_'+op+' 1'))]){
        gl.attachShader(p,shader);gl.deleteShader(shader);
      }
      gl.linkProgram(p);
      if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
      programs.set(op,p);return p;
    }
    return function draw(preset,progress,a,b,w,h,output){
      if(gl.isContextLost())throw Error('WebGL 上下文已丢失');
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      gl.viewport(0,0,w,h);
      const p=program(preset.op);
      gl.useProgram(p);
      const loc=name=>gl.getUniformLocation(p,name);
      gl.uniform1f(loc('t'),progress);gl.uniform1f(loc('k'),preset.value);
      gl.uniform1f(loc('aspect'),w/h);
      for(const [i,input] of [a,b].entries()){
        gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,textures[i]);
        for(const key of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,key,gl.MIRRORED_REPEAT);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,input);
        gl.uniform1i(loc(i?'b':'a'),i);
      }
      gl.drawArrays(gl.TRIANGLES,0,3);
      if(output){
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,output);
        const row=w*4,tmp=new Uint8Array(row);
        for(let i=0;i<Math.floor(h/2);i++){
          const top=i*row,bottom=(h-1-i)*row;
          tmp.set(output.subarray(top,top+row));output.copyWithin(top,bottom,bottom+row);output.set(tmp,bottom);
        }
      }
      const error=gl.getError();
      if(error)throw Error('WebGL 渲染错误 '+error);
      return canvas;
    };
  }
  root.CutGPU={create};
})(globalThis);
