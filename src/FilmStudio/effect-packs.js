// Only local, declarative presets. A pack cannot inject scripts or shader source.
const fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'effects');
const operators=['zoom','whip','spin','haze','flare','iris','slant','blinds','ripple','rgb','signal'];
function load(dir=root){
  const ids=new Set(['mix','black','white','left','up']),list=[];
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    if(!entry.isDirectory())continue;
    const file=path.join(dir,entry.name,'manifest.json');
    const {version,presets}=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!Number.isSafeInteger(version)||version<1||!Array.isArray(presets))throw Error('无效转场包 '+file);
    for(const [id,name,group,seconds,hint,op,value] of presets){
      if(![id,name,group,hint].every(s=>typeof s==='string'&&s.trim())||
         !/^[a-z][a-z0-9-]*$/.test(id)||ids.has(id)||!operators.includes(op)||
         !Number.isFinite(seconds)||seconds<=0||seconds>2||!Number.isFinite(value)||Math.abs(value)>32)
        throw Error('无效或重复的转场 '+file+' '+id);
      ids.add(id);
      list.push({id,name,group,seconds,hint,op,value,version});
    }
  }
  return list;
}
module.exports={load,presets:load()};
