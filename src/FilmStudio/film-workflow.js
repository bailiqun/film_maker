'use strict';

const { createHash } = require('crypto');

async function checkFilmWorkflow(project, shot, fileStamp, fail) {
  const workflow = project.nodes.find(node => node.id === 'film-workflow');
  if (!workflow) return null;

  const findRef = (node, role) => {
    const matches = (node.refs || []).filter(ref => ref.role === role);
    return matches.length === 1 && project.nodes.find(item => item.id === matches[0].id);
  };
  const stamps = new Map();
  const approved = async (node, role, kind) => {
    const source = findRef(node, role);
    if (!source || source.kind !== kind || source.status !== 'approved' || !source.file) {
      throw fail(`「${node.title}」需要已定版的${role}（${kind}）`);
    }
    const stamp = await fileStamp(source.file);
    if (!stamp) {
      throw fail(`「${node.title}」需要已定版且文件可读的${role}（${kind}）`);
    }
    stamps.set(source.id, stamp);
    return source;
  };
  const checkShot = async node => {
    const spec = node.gen?.workflow;
    if (!spec || !['pilot', 'production'].includes(spec.phase)) {
      throw fail('请先在 gen.workflow 声明镜头阶段（pilot / production）及角色、道具、音色');
    }
    for (const key of ['cast', 'props', 'voices']) {
      if (!Array.isArray(spec[key]) || spec[key].some(name => typeof name !== 'string' || !name.trim()) ||
          new Set(spec[key]).size !== spec[key].length) {
        throw fail(`gen.workflow.${key} 必须是名称数组，空项用 []`);
      }
    }
    const script = await approved(workflow, '剧本', 'text');
    const shotlist = await approved(node, '分镜', 'text');
    const frame = await approved(node, '首帧', 'image');
    const images = [await approved(node, '场景', 'image')];
    const voices = new Map();
    const inputs = [script, shotlist, frame];
    for (const name of spec.cast) {
      const card = await approved(node, `角色·${name}`, 'text');
      inputs.push(card);
      images.push(await approved(card, '三视图', 'image'));
      if (spec.voices.includes(name)) voices.set(name, await approved(card, '音色', 'audio'));
    }
    for (const name of spec.props) images.push(await approved(node, `道具·${name}`, 'image'));
    for (const name of spec.voices) {
      const voice = voices.get(name) || await approved(workflow, `声音·${name}`, 'audio');
      if (findRef(node, `音色·${name}`)?.id !== voice.id) {
        throw fail(`「${node.title}」需要绑定 ${name} 的同一份定版音色`);
      }
      voices.set(name, voice);
    }
    if (spec.voices.length > 3) throw fail('单镜头最多绑定 3 条音色，请拆镜');
    if (voices.size && !['reference', 'post'].includes(spec.voiceMode)) {
      throw fail('有音色的镜头必须声明 voiceMode（reference / post）');
    }
    const coveredImages = images.filter(image => image.id !== frame.id);
    for (const image of coveredImages) {
      if (!(frame.refs || []).some(ref => ref.id === image.id)) {
        throw fail(`首帧「${frame.title}」缺少资产引用「${image.title}」`);
      }
    }
    const audio = spec.voiceMode === 'reference' ? spec.voices.map(name => voices.get(name)) : [];
    const fingerprint = createHash('sha256').update(JSON.stringify({
      gen: node.gen,
      refs: node.refs,
      assets: [...inputs, ...images, ...voices.values()].map(asset => [asset.id, asset.file, stamps.get(asset.id), asset.refs])
    })).digest('hex');
    return { frame, audio, fingerprint };
  };

  const result = await checkShot(shot);
  const pilot = findRef(workflow, '试拍');
  if (shot.gen.workflow.phase === 'pilot') {
    if (pilot?.id !== shot.id) throw fail('请先把这条镜头连接到制作总控的「试拍」引用');
  } else {
    if (pilot?.kind !== 'video' || pilot.gen?.workflow?.phase !== 'pilot' ||
        pilot.status !== 'approved' || !pilot.file || !(await fileStamp(pilot.file))) {
      throw fail('批量制作前，请先完成并批准制作总控指定的试拍');
    }
    const version = (pilot.versions || []).find(take => take.file === pilot.file);
    if (version?.workflowFingerprint !== (await checkShot(pilot)).fingerprint) {
      throw fail('试拍素材或镜头配置已变更，请按当前配置重新试拍并批准');
    }
  }
  return result;
}

module.exports = { checkFilmWorkflow };
