// Shared 24-unit strokes keep tool icons sharp at every display scale.
(function(root){
  const glyphs={
    select:'M5 3l15 10-7 1 4 7-3 1-4-7-5 4z',
    blade:'M3 5h18v4l-2 3 2 3v4H3v-4l2-3-2-3zM4 9h16M4 15h16M12 9v6',
    left:'M12 4L3 9l9 5V10h6V8h-6zM19 12l-8 5 8 4v-3h3v-3h-3z',
    right:'M12 4l9 5-9 5V10H6V8h6zM5 12l8 5-8 4v-3H2v-3h3z',
    arrow:'M7 10l5 4 5-4',
    Undo:'M8 4L5 7h10a6 6 0 0 1 0 12H6',
    Redo:'M16 4l3 3H9a6 6 0 0 0 0 12h9',
    Split:'M5 4h4v16H5M19 4h-4v16h4',
    In:'M19 4h-4v16h4M9 4v16M5 4h.2M5 8h.2M5 12h.2M5 16h.2M5 20h.2',
    Out:'M5 4h4v16H5M15 4v16M19 4h.2M19 8h.2M19 12h.2M19 16h.2M19 20h.2',
    Remove:'M3 6h18M9 3h6M5 6l1 15h12l1-15',
    Marker:'M6 4h12v10l-6 6-6-6z',
    Analyze:'M15 19H2V4h19v8M6 9h10M6 13h5M16 14l5 5m-5 0 5-5M18 20a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M23 20a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
    Record:'M9 2h6v13H9zM5 11v7h14v-7M12 18v4M9 22h6',
    Magnet:'M2 9h4v6H2zM15 9h7v6h-7zM9 12h9M11 10l-2 2 2 2',
    Snap:'M2 9h8v6H2zM14 9h8v6h-8zM12 2v3M5 4l2 2M19 4l-2 2M12 19v3M5 20l2-2M19 20l-2-2',
    Link:'M10 10V8H2v8h8v-2M14 10V8h8v8h-8v-2M7 12h10',
    Skim:'M7 8H2v7h5M13 8h9v4M10 3v18M14 12l7 4-3 1 2 4-2 1-2-4-2 2z',
    Fit:'M10 15H2V5h20v8M6 5v4M10 5v2M14 5v2M18 5v3M19 16a4 4 0 1 1-8 0 4 4 0 1 1 8 0M18 19l3 3',
    Minus:'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6',
    Plus:'M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l4 4M8 11h6M11 8v6',
    More:'M12 5v.4M12 12v.4M12 19v.4'
  };
  const svg=id=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+glyphs[id]+'"/></svg>';
  const modes={select:['选择','A'],blade:['分割','B'],left:['向左全选','['],right:['向右全选',']']};
  function init(dialog,actions){
    const bar=dialog.querySelector('#cutToolbar'),popup=dialog.querySelector('#cutPopup'),tip=dialog.querySelector('#cutTip');
    const cmd=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl+';
    const get=id=>dialog.querySelector('#cut'+id);
    const flags={Magnet:true,Snap:true,Link:true,Skim:false};
    const labels={Magnet:'主轨磁吸',Snap:'自动吸附',Link:'片段联动',Skim:'预览轴'};
    let mode='select',opener;
    const volume=get('Volume').parentElement;
    function label(b,title,key=''){
      b.ariaLabel=title;b.dataset.tip=title+(key?' ('+key+')':'');b.removeAttribute('title');
    }
    function close(){
      if(opener)opener.setAttribute('aria-expanded','false');
      if(popup.contains(volume))get('Extras').append(volume);
      opener=null;popup.hidden=true;
    }
    function choose(id){
      mode=id;close();bar.dataset.mode=id;get('Track').dataset.mode=id;
      const b=get('Mode');b.innerHTML=svg(id)+svg('arrow');label(b,...modes[id]);
    }
    function toggle(id){
      flags[id]=!flags[id];update(id);close();
      if(id==='Skim')actions.endSkim();
      if(id==='Link')actions.refresh();
    }
    function update(id){
      const b=get(id);b.setAttribute('aria-pressed',flags[id]);
      label(b,(flags[id]?'关闭':'开启')+labels[id],{Magnet:'P',Snap:'N'}[id]);
    }
    function open(anchor,content){
      if(opener===anchor)return close();
      close();tip.hidden=true;opener=anchor;anchor.setAttribute('aria-expanded','true');
      popup.replaceChildren();popup.hidden=false;
      function option(text,run,{key='',icon,active=false,disabled=false}={}){
        const b=document.createElement('button');b.type='button';b.disabled=disabled;
        if(icon)b.innerHTML=svg(icon);
        b.append(text);b.classList.toggle('active',active);
        const k=document.createElement('kbd');k.textContent=key;b.append(k);
        b.onclick=()=>{close();run();};popup.append(b);
      }
      content(option);
      const r=anchor.getBoundingClientRect();
      popup.style.left=Math.max(6,Math.min(r.left,innerWidth-popup.offsetWidth-8))+'px';
      popup.style.top=(r.bottom+popup.offsetHeight+8<innerHeight?r.bottom+4:Math.max(6,r.top-popup.offsetHeight-4))+'px';
    }
    function menu(id,fn){
      const b=get(id);b.setAttribute('aria-haspopup','true');b.setAttribute('aria-expanded','false');
      b.onclick=()=>open(b,fn);
    }
    const titles={Mode:'选择',Undo:'撤销',Redo:'重做',Split:'分割',In:'删除左侧',Out:'删除右侧',Remove:'删除',Marker:'添加标记',Analyze:'智能剪辑',Record:'录音',LinkMenu:'联动设置',SkimMenu:'预览轴设置',Fit:'适应时间轴',Minus:'缩小时间轴',Plus:'放大时间轴',More:'更多操作',...labels};
    const keys={Undo:cmd+'Z',Redo:cmd+'⇧Z',Split:cmd+'B',Remove:'⌫',Marker:'M'};
    for(const [id,title] of Object.entries(titles)){
      const b=get(id);label(b,title,keys[id]);
      if(id!=='Mode')b.innerHTML=svg(id.endsWith('Menu')?'arrow':id);
      if(id in flags){b.onclick=()=>toggle(id);update(id);}
    }
    choose('select');
    menu('Mode',option=>{
      for(const [id,[name,key]] of Object.entries(modes))option(name,()=>choose(id),{key,icon:id,active:mode===id});
    });
    menu('Analyze',option=>{
      for(const id of ['Scenes','Rough','Detach'])option(get(id).textContent,()=>get(id).click(),{disabled:get(id).disabled});
    });
    menu('LinkMenu',option=>{
      option('联动分离的原声',()=>toggle('Link'),{key:flags.Link?'✓':''});
      option('关联所选片段',()=>actions.link(true),{disabled:actions.count()<2});
      option('解除关联',()=>actions.link(false),{disabled:!actions.hasLink()});
    });
    menu('SkimMenu',option=>{
      option('鼠标悬停预览',()=>toggle('Skim'),{key:flags.Skim?'✓':''});
      option('跳到上个标记',()=>actions.jump(-1));
      option('跳到下个标记',()=>actions.jump(1));
    });
    menu('More',option=>{
      popup.append(get('Volume').parentElement);
      for(const id of ['Detach','Scenes','Rough','Reset'])option(get(id).ariaLabel||get(id).textContent,()=>get(id).click(),{disabled:get(id).disabled});
    });
    dialog.addEventListener('pointerdown',e=>{if(!popup.contains(e.target)&&!opener?.contains(e.target))close();},true);
    dialog.addEventListener('cancel',e=>{if(opener){e.preventDefault();close();}});
    bar.addEventListener('pointerover',e=>{
      const b=e.target.closest('[data-tip]');if(!b||opener||b.disabled)return;
      const r=b.getBoundingClientRect();tip.textContent=b.dataset.tip;tip.hidden=false;
      tip.style.left=Math.max(6,Math.min(innerWidth-tip.offsetWidth-6,r.left+(r.width-tip.offsetWidth)/2))+'px';
      tip.style.top=r.bottom+6+'px';
    });
    bar.addEventListener('pointerout',()=>tip.hidden=true);
    bar.addEventListener('click',()=>tip.hidden=true);
    function key(e){
      const k=e.key.toLowerCase();
      if(e.ctrlKey||e.metaKey||e.altKey)return false;
      const id=Object.keys(modes).find(id=>modes[id][1].toLowerCase()===k);
      if(id)choose(id);
      else if(k==='escape'&&(opener||mode!=='select')){if(opener)close();else choose('select');}
      else if(['p','n','m'].includes(k)){if(!e.repeat)get(({p:'Magnet',n:'Snap',m:'Marker'})[k]).click();}
      else return false;
      return true;
    }
    return {flags,key,get mode(){return mode;},reset(){choose('select');tip.hidden=true;},
      recording(on){const b=get('Record');b.setAttribute('aria-pressed',on);label(b,on?'停止录音':'录音');}};
  }
  root.CutToolbar={init,splitPath:glyphs.Split};
})(globalThis);
