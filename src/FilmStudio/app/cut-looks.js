// Shared by the browser and FFmpeg. Each row is a stable ID, label,
// saturation %, contrast % and RGB offsets in 8-bit sRGB.
(function(root){
  const groups={
    日常:[
      ['vivid','鲜明',135,115,0,0,0],['soft','柔和',80,90,10,10,10],
      ['clear','清透',110,106,5,10,14],['sun','晴日',119,103,17,10,-5]],
    电影:[
      ['teal','青橙',125,126,8,1,-5],['dusk','暮色',76,114,12,-9,4],
      ['steel','冷峻',58,121,-15,-4,10],['sand','沙丘',83,113,21,7,-19],
      ['crime','悬疑',48,133,-21,-8,-12],['night','蓝调夜',92,118,-28,-13,10]],
    人像:[
      ['cream','奶油',78,84,23,15,6],['peach','蜜桃',97,96,20,5,8],
      ['porcelain','冷白',76,103,9,13,22],['rose','柔粉',88,87,22,4,16]],
    胶片:[
      ['amber','琥珀',96,92,19,4,-17],['print','旧相纸',39,84,22,11,-9],
      ['mint','薄荷绿',86,87,-6,13,6],['fade','褪色',57,75,4,1,10]],
    风景:[
      ['sea','晴海',142,110,-14,7,22],['forest','森林',118,114,-12,9,-10],
      ['sunset','落日',135,108,26,1,-20],['snow','雪境',62,110,12,19,27]],
    美食:[
      ['honey','蜜糖',128,111,20,8,-10],['fresh','鲜果',149,104,9,12,-3],
      ['cafe','咖啡',71,123,9,-7,-21],['milk','奶白',92,93,22,20,14]],
    夜景:[
      ['neon','霓虹',157,128,7,-18,24],['cyber','电光蓝',143,123,-20,0,31],
      ['purple','紫夜',107,117,3,-22,22],['street','钨丝灯',92,128,23,2,-25]],
    黑白:[
      ['mono','黑白',0,100,0,0,0],['noir','黑色电影',0,151,-12,-12,-12],
      ['silver','银灰',0,79,12,12,12],['ink','墨色',0,119,-26,-26,-26]]
  };
  const all=Object.entries(groups).flatMap(([group,rows])=>rows.map(([id,name,sat,contrast,...offset])=>({group,id,name,sat,contrast,offset})));
  const find=id=>all.find(p=>p.id===id);
  function tone({look,intensity=1}){
    const p=find(look);
    if(!p||!intensity)return null;
    const sat=1+(p.sat/100-1)*intensity;
    const gain=1+(p.contrast/100-1)*intensity;
    const rgb=p.offset.map(v=>[gain,(1-gain)*127.5+v*intensity]);
    // Cool shadows and warm highlights cross at the midtones.
    if(look==='teal')for(const [i,slope] of [.24,-.09,-.32].entries()){
      rgb[i][0]+=slope*intensity;
      rgb[i][1]-=127.5*slope*intensity;
    }
    return {sat,rgb};
  }
  const api={all,find,tone};
  if(typeof module!=='undefined')module.exports=api;
  else root.CutLooks=api;
})(globalThis);
