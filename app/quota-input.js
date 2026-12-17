// 剩余余额设置窗脚本：读取当前值，保存回主进程
const q = document.getElementById('q');
const ok = document.getElementById('ok');

if (window.pet && window.pet.log) window.pet.log('quota-input loaded');

if (window.pet && window.pet.onBalance) {
  window.pet.onBalance((v) => {
    q.value = v;
    q.focus();
    q.select();
  });
} else {
  document.querySelector('.tip').textContent = '加载失败：preload 未生效';
}

function save() {
  // 支持两位小数
  const v = Math.round(Number(q.value) * 100) / 100;
  if (window.pet && window.pet.log) window.pet.log('quota-input save -> ' + v);
  if (v > 0 && window.pet && window.pet.setBalance) window.pet.setBalance(v);
}

ok.addEventListener('click', save);
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') save();
});
