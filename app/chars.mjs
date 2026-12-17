// 角色定义：素材来自 Realfie57/workbuddy-pointpal（MIT），
// qx/qy 为该素材上「平板屏幕」四角坐标 [左上, 右上, 右下, 左下]，hx/hy 为伤害数字起点（原图像素坐标）。
export const PET_HEIGHT = 280;

export const CHARS = [
  {
    id: 'dsh',
    name: '大肥鱼（去尾版）',
    file: 'assets/sprite.webp',
    w: 1024, h: 1024,
    qx: [527.0, 909.1, 945.4, 563.4],
    qy: [693.9, 627.6, 836.1, 902.6],
    hx: 660, hy: 356,
  },
  {
    id: 'dsh-full',
    name: '大肥鱼（完整版）',
    file: 'assets/characters/sprite-dsh.webp',
    w: 1536, h: 1024,
    qx: [1039.0, 1421.1, 1457.4, 1075.4],
    qy: [693.9, 627.6, 836.1, 902.6],
    hx: 1152, hy: 369,
  },
  {
    id: 'claude',
    name: 'Claude（完整版）',
    file: 'assets/characters/sprite-claude.webp',
    w: 1536, h: 1024,
    qx: [1039.0, 1421.1, 1457.4, 1075.4],
    qy: [693.9, 627.6, 836.1, 902.6],
    hx: 1152, hy: 369,
  },
  {
    id: 'claude-detailed',
    name: 'Claude（去尾版）',
    file: 'assets/characters/sprite-claude_detailed.webp',
    w: 1024, h: 1024,
    qx: [527.0, 908.9, 945.2, 563.3],
    qy: [693.8, 627.4, 836.3, 902.7],
    hx: 640, hy: 369,
  },
  {
    id: 'gemini',
    name: 'Gemini（完整版）',
    file: 'assets/characters/sprite-gemini.webp',
    w: 1536, h: 1024,
    qx: [1039.6, 1421.9, 1458.2, 1075.9],
    qy: [694.1, 627.8, 836.9, 903.3],
    hx: 1152, hy: 369,
  },
  {
    id: 'gemini-detailed',
    name: 'Gemini（去尾版）',
    file: 'assets/characters/sprite-gemini_detailed.webp',
    w: 1024, h: 1024,
    qx: [527.6, 909.9, 946.2, 563.9],
    qy: [694.1, 627.8, 836.9, 903.3],
    hx: 640, hy: 369,
  },
  {
    id: 'gpt',
    name: 'GPT（完整版）',
    file: 'assets/characters/sprite-gpt.webp',
    w: 1536, h: 1024,
    qx: [1039.3, 1421.0, 1457.3, 1075.7],
    qy: [693.7, 627.2, 835.8, 902.3],
    hx: 1152, hy: 369,
  },
  {
    id: 'gpt-detailed',
    name: 'GPT（去尾版）',
    file: 'assets/characters/sprite-gpt_detailed.webp',
    w: 1024, h: 1024,
    qx: [527.3, 909.0, 945.3, 563.7],
    qy: [693.7, 627.2, 835.8, 902.3],
    hx: 640, hy: 369,
  },
];

export const DEFAULT_CHAR = 'dsh';

export function getChar(id) {
  return CHARS.find((c) => c.id === id) || CHARS.find((c) => c.id === DEFAULT_CHAR) || CHARS[0];
}
