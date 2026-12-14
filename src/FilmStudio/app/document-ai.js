'use strict';
function mountDocumentAI({panel,article,bar,blocks,pid,title,nodeId,field,apply}){
  const agent=window.creationAgent;
  bar.insertAdjacentHTML('beforeend','<button type="button" data-tool="ai" aria-expanded="false" aria-controls="agentPanel" title="创作Agent（⌘ / Ctrl + J）"><img src="/app/agent-orb.gif" alt="">创作Agent</button>');
  const button=bar.lastElementChild;
  let opened=false,revision=null;
  // Prompts are a single editable section. Count non-empty lines, never visual wraps.
  function paragraphs(){
    const rows=[];
    blocks.forEach((source,i)=>{
      const lines=field==='text' && blocks.length>1 ? [{index:0,0:source.trimEnd()}] : source.matchAll(/[^\r\n]+/g);
      for(const m of lines){
        if(!m[0].trim())continue;
        rows.push({i,start:m.index,end:m.index+m[0].length,text:m[0]});
      }
    });
    return rows;
  }
  function signature(text){
    let hash=2166136261;
    for(let j=0;j<text.length;j++)hash=Math.imul(hash^text.charCodeAt(j),16777619);
    return hash>>>0;
  }
  function extent(rows,a,b){
    const first=rows[a-1],last=rows[b-1];
    if(!Number.isInteger(a) || !Number.isInteger(b) || !first || !last || a>b)return;
    const source=blocks.slice(first.i,last.i+1).join('');
    const end=source.length-blocks[last.i].length+last.end;
    return {first,last,source,end,text:source.slice(first.start,end)};
  }
  function reference(rows,x,y){
    const a=Math.min(x,y),b=Math.max(x,y);
    return {paragraph:true,nodeId,field,document:title,from:a,to:b,
      title:a===b?'第 '+a+' 段':'第 '+a+'–'+b+' 段',hash:signature(extent(rows,a,b).text)};
  }
  function resolve(part,rows=paragraphs()){
    if(part.nodeId!==nodeId || part.field!==field)return;
    const area=extent(rows,part.from,part.to);
    if(area && signature(area.text)===part.hash)return area;
  }
  function clear(){
    CSS.highlights?.delete('agent-paragraph');
    article.querySelectorAll('.ag-lit').forEach(el=>el.classList.remove('ag-lit'));
  }
  // Measure against the stored token, not the thumbnail or audio label.
  function point(row,atEnd){
    const el=article.children[row.i];
    const offset=atEnd?row.end:row.start;
    if(!el.isContentEditable && field!=='prompt'){
      const children=el.querySelectorAll('.md>p,.md>h2,.md>h3,.md>h4,.md>h5,.md li,.md>blockquote,.fountain>*');
      if(blocks.length===1 && children.length){
        const lines=[];
        for(const child of children){
          let pos=0;
          for(const br of child.querySelectorAll(':scope > br')){
            const index=Array.prototype.indexOf.call(child.childNodes,br);
            lines.push([child,pos,index]);pos=index+1;
          }
          lines.push([child,pos,child.childNodes.length]);
        }
        const line=lines[paragraphs().findIndex(r=>r.start===row.start)];
        if(line)return [line[0],line[atEnd?2:1]];
      }
      return [el,atEnd?el.childNodes.length:0];
    }
    let pos=Number(el.dataset.sourceOffset||0);
    for(const [index,node] of el.childNodes.entries()){
      const len=node.dataset?.imageToken?.length??(node.nodeName==='BR'?1:node.textContent.length);
      if(offset<=pos+len){
        if(node.nodeType===3)return [node,Math.max(0,offset-pos)];
        return [el,index+Number(offset>pos)];
      }
      pos+=len;
    }
    return [el,el.childNodes.length];
  }
  function highlight(part,scroll=true){
    clear();
    const area=resolve(part);if(!area)return;
    const range=document.createRange();
    range.setStart(...point(area.first,false));range.setEnd(...point(area.last,true));
    if(CSS.highlights)CSS.highlights.set('agent-paragraph',new Highlight(range));
    for(const el of article.querySelectorAll('[data-image-token]'))if(range.intersectsNode(el))el.classList.add('ag-lit');
    if(scroll){
      const main=article.parentElement,box=main.getBoundingClientRect(),rect=range.getBoundingClientRect();
      if(rect.top<box.top || rect.bottom>box.bottom)main.scrollTop+=rect.top-box.top-42;
    }
  }
  function menu(root,query,insert){
    const rows=paragraphs();
    if(!rows.length)return;
    const entry=document.createElement('button');
    entry.type='button';entry.className='agMentionSelect ag-pick';
    entry.textContent='¶  引用段落';
    const hint=document.createElement('small');hint.textContent='也可直接在正文中拖选';
    entry.append(hint);root.append(entry);
    function list(){
      root.replaceChildren();root.scrollTop=0;
      hint.textContent='单击引用一段，按住拖动可选多段';
      root.append(hint);
      let anchor=0;
      rows.forEach((row,i)=>{
        const n=i+1;
        const btn=document.createElement('button');btn.type='button';btn.className='agMentionSelect ag-pick';
        const label=document.createElement('span');label.textContent='第 '+n+' 段';
        btn.append(label,row.text.replace(/\{\{(?:image|audio):([^{}]+)\}\}/g,(_,id)=>byId(id)?.title||'素材'));
        const show=()=>{
          const part=reference(rows,anchor||n,n);
          highlight(part);
          for(const [index,item] of root.querySelectorAll('button').entries())
            item.classList.toggle('in-range',index+1>=part.from && index+1<=part.to);
        };
        btn.onmouseenter=btn.onfocus=show;
        btn.onmousedown=e=>{if(e.button===0){e.preventDefault();anchor=n;show();}};
        btn.onmouseup=e=>{if(anchor && e.button===0){insert(reference(rows,anchor,n));anchor=0;}};
        btn.onclick=e=>{if(!e.detail)insert(reference(rows,n,n));};
        root.append(btn);
      });
      root.onmouseleave=clear;
    }
    entry.onclick=list;
    if(/^段落?$/.test(query)){list();return true;}
  }
  function rowAt(node,offset,rows){
    const i=Array.from(article.children).findIndex(el=>el.contains(node));
    if(i<0)return;
    const range=document.createRange();range.setStart(node,offset);range.collapse(true);
    const found=rows.findIndex(row=>row.i===i && range.comparePoint(...point(row,true))>=0);
    return found<0?rows.findLastIndex(row=>row.i===i)+1:found+1;
  }
  article.addEventListener('mouseup',e=>{
    if(!opened || !agent.picking() || e.button!==0)return;
    const sel=getSelection(),rows=paragraphs();
    if(!sel.rangeCount || !rows.length)return;
    const r=sel.isCollapsed?document.caretRangeFromPoint?.(e.clientX,e.clientY):sel.getRangeAt(0);
    if(!r)return;
    const a=rowAt(r.startContainer,r.startOffset,rows),b=rowAt(r.endContainer,r.endOffset,rows);
    if(a && b)agent.insert(reference(rows,a,b));
  });
  article.addEventListener('click',e=>{
    if(opened && document.activeElement?.id==='agentPrompt' && e.detail && e.target.closest('section') && suppressClick){
      e.preventDefault();e.stopPropagation();
    }
  },true);
  let suppressClick=false;
  article.addEventListener('mousedown',()=>{suppressClick=opened && agent.picking();},true);

  function discard(){revision?.remove();revision=null;}
  function request(parts){
    const rows=paragraphs(),areas=parts.map(part=>resolve(part,rows));
    if(areas.some(a=>!a)){toast('引用的段落已变化，请删除标签后重新 @ 引用');return false;}
    const {first,last,source,end,text}=areas[0],snapshot=blocks.join('');
    return {owner:bridge,data:{文档:title,类型:field,段落:parts[0].title,
      上文:blocks.slice(0,first.i).join('')+source.slice(0,first.start),选区:text,
      下文:source.slice(end)+blocks.slice(last.i+1).join(''),参考段落:areas.slice(1).map(a=>a.text)},
      preview(reply,line){
        if(!line || !/^\s*【改稿】/.test(reply))return;
        reply=reply.replace(/^\s*【改稿】[ \t]*\r?\n?/,'').trimEnd();
        if(!reply.trim())return;
        discard();
        const actions=revision=document.createElement('span');actions.className='da-actions';
        actions.innerHTML='<button type="button">编辑</button><button type="button">放弃</button><button type="button" class="da-apply"></button>';
        const accept=actions.lastElementChild;
        accept.textContent='替换'+parts[0].title;
        actions.children[1].onclick=discard;
        const draft=document.createElement('textarea');
        draft.value=reply;draft.rows=5;draft.hidden=true;
        draft.setAttribute('aria-label','编辑改稿');
        actions.firstElementChild.onclick=()=>{draft.hidden=false;draft.focus();};
        actions.prepend(draft);
        accept.onclick=()=>{
          if(snapshot!==blocks.join('') || S.pid!==pid || !panel.isConnected)return toast('正文已变化，请重新引用');
          const refs=s=>JSON.stringify(s.match(/\{\{(?:image|audio):[^{}]+\}\}/g)||[]);
          if(!draft.value.trim())return toast('请先填写改稿内容');
          const after=source.slice(0,first.start)+draft.value+source.slice(end);
          if(refs(source)!==refs(after))return toast('改稿改变了素材引用，请重新生成');
          apply(first.i,last.i,after);discard();clear();
        };
        line.append(actions);
      }};
  }
  const bridge={article,menu,highlight,clear,request,close,reset:discard};
  const observer=new MutationObserver(()=>{if(!panel.isConnected)close();});
  function close(){
    if(!opened)return;
    opened=false;observer.disconnect();clear();discard();agent.release(bridge);
    button.setAttribute('aria-expanded','false');panel.classList.remove('with-ai');
  }
  function toggle(){
    if(opened)return close();
    opened=true;
    button.setAttribute('aria-expanded','true');panel.classList.add('with-ai');
    agent.dock(panel.querySelector('.rbody'),bridge);
    observer.observe(panel.parentElement,{childList:true});
  }
  panel.addEventListener('keydown',e=>{
    if(!e.isComposing && (e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='j'){
      e.preventDefault();e.stopPropagation();if(!opened)toggle();else agent.focus();
    }
  });
  return {toggle,close};
}
