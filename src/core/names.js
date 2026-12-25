import { identity, spaced } from './normalize.js';

const NAMES = {
  'weld-10': '焊接', 'clean-20': '清理', 'assemble-30': '装配', 'inspect-40': '检验', 'ctq-nut-seat-spatter': '螺母座面焊渣',
  'caliper-bolt-torque': '卡钳螺栓拧紧力矩', 'bolt-angle': '螺栓拧的角度', deg: '度',
  visible_particle: '颗', particle_per_cm2: '颗/cm²',
};

// 一句话里用的短名字。没有中文名的特性不说名字，只说是哪一格。
const SHORT = { 'ctq-nut-seat-spatter': '焊渣' };

const nameOf = (code) => (Object.hasOwn(NAMES, identity(code)) ? NAMES[identity(code)] : null);

export const stepName = (code) => (nameOf(code) ? `${nameOf(code)} ${code}` : /^\d+$/.test(code ?? '') ? `工序 ${code}` : code ?? '没写工序');
export const characteristicName = (code) => nameOf(code) ?? code ?? '没写特性';
export const shortName = (code) => SHORT[identity(code)] ?? '';
export const unitName = (code) => nameOf(code) ?? code;
export const pairName = (pair) => spaced(`${stepName(pair.process_step_id)} 的${characteristicName(pair.characteristic_id)}`);
// 后面还要接“的上限”时，前一个“的”省掉：工序 30 拧紧力矩的上限。
export const partOf = (group, part) => `${group.replace(/ 的 ?/, ' ')}的${part}`;
