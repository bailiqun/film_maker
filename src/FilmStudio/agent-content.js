'use strict';

// Older clients sent their images as a separate list after the message.
function orderedContent(text, images, parts, formatImage, prefix='') {
  const textBlock=text=>({type:'text',text});
  if (!images.length || !Array.isArray(parts) || !parts.some(p=>Number.isInteger(p?.imageIndex))) {
    return [textBlock(prefix+text), ...images.map(formatImage)];
  }
  const blocks=[];
  let buffer=prefix;
  for (const part of parts) {
    if (typeof part==='string') buffer+=part;
    else if (Number.isInteger(part?.imageIndex) && images[part.imageIndex]) {
      if (buffer) blocks.push(textBlock(buffer));
      buffer='';
      blocks.push(formatImage(images[part.imageIndex]));
    } else if (part?.id) buffer+='{{'+part.title+'|'+part.id+'}}';
  }
  if (buffer) blocks.push(textBlock(buffer));
  return blocks;
}

module.exports={orderedContent};
