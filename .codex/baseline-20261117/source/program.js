// NC 解析入口统一到块解释器。
import { interpretProgram } from './nc.js';
export { interpretProgram, defaultModal, defaultControllerData, macroExpression } from './nc.js';
export const linearPreview = (text, system = 'mill', options = {}) => interpretProgram(text, system, options);

export const turningProgram = `%
O0102 (TURNING PATH PREVIEW)
G21 G18 G40 G98
G54
S800 M3
G00 X100. Z100.
G00 X64. Z5.
G01 Z0. F150
G01 X58. Z-4.
G01 Z-28.
G01 X50. Z-32.
G01 Z-54.
G01 X42. Z-58.
G01 Z-78.
G01 X64.
G00 X100. Z100.
M30
%`;

export const escapeHtml = text => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
