'use strict';
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);
const {outputs,ratios}=require('./app/image-sizes');

function takeOutputSize(args){
  const size=args.output_size;
  delete args.output_size;
  if(!size) return;
  if(!Object.values(outputs).some(list=>list[ratios.indexOf(args.aspect_ratio)]===size))
    throw new Error('输出尺寸与比例不匹配，请重新选择图片大小');
  return size;
}

async function resizeImage(src,dst,size){
  const [w,h]=size.split('x');
  await execFile('ffmpeg',['-nostdin','-v','error','-n','-i',src,'-frames:v','1',
    '-vf',`scale=${w}:${h}:flags=lanczos:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`,dst],
    {timeout:60000});
}
module.exports={takeOutputSize,resizeImage};
