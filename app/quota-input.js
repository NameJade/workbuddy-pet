// 剩余余额设置窗脚本：读取当前值，保存回主进程
const q = document.getElementById('q');
const ok = document.getElementById('ok');
const unlimited = document.getElementById('unlimited');

if (window.pet && window.pet.log) window.pet.log('quota-input loaded');

if (window.pet && window.pet.onBalance) {
  window.pet.onBalance((v) => {
    q.value = v === null ? '' : v;
    q.placeholder = v === null ? '当前：∞ 无限' : '留空表示无限';
    q.focus();
    q.select();
  });
} else {
  document.querySelector('.tip').textContent = '加载失败：preload 未生效';
}

function save() {
  if (!window.pet || !window.pet.setBalance) return;
  const raw = q.value.trim();
  if (!raw) {
    window.pet.log('quota-input save -> ∞');
    window.pet.setBalance(null);
    return;
  }
  // 支持两位小数
  const v = Math.round(Number(raw) * 100) / 100;
  if (window.pet && window.pet.log) window.pet.log('quota-input save -> ' + v);
  if (Number.isFinite(v) && v >= 0) window.pet.setBalance(v);
}

ok.addEventListener('click', save);
unlimited.addEventListener('click', () => {
  q.value = '';
  save();
});
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') save();
});
