// 联机输入窗脚本：mode 由 URL query 决定（nick=昵称 / code=大厅码 / text=文字消息）
const q = document.getElementById('q');
const ok = document.getElementById('ok');
const label = document.getElementById('label');
const tip = document.getElementById('tip');

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'code' ? 'code' : params.get('mode') === 'text' ? 'text' : 'nick';

if (window.pet && window.pet.log) window.pet.log('lobby-input loaded, mode=' + mode);

if (mode === 'code') {
  label.textContent = '大厅码：';
  tip.textContent = '输入房主分享的 6 位大厅码，需在同一网络';
  q.placeholder = '如 3KQ7AZ';
  q.style.textTransform = 'uppercase';
} else if (mode === 'text') {
  label.textContent = '发消息：';
  tip.textContent = '60 字以内，发送后大厅里所有桌宠头顶都会冒出气泡';
  q.placeholder = '说点什么…';
  q.maxLength = 60;
} else {
  tip.textContent = '大厅里会显示这个名字（最多 20 字）';
  q.placeholder = '最多 20 字';
}

// 主进程预填（config.nick 或空）
if (window.pet && window.pet.onLobbyPrefill) {
  window.pet.onLobbyPrefill((v) => {
    if (v) q.value = v;
    q.focus();
    q.select();
  });
} else {
  tip.textContent = '加载失败：preload 未生效';
}

function submit() {
  const v = q.value.trim();
  if (mode === 'nick') {
    if (v && window.pet && window.pet.setNick) {
      window.pet.log('lobby-input nick -> ' + v);
      window.pet.setNick(v.slice(0, 20));
    }
  } else if (mode === 'text') {
    if (v && window.pet && window.pet.sendLobbyChat) {
      window.pet.log('lobby-input chat -> ' + v);
      window.pet.sendLobbyChat('text', v.slice(0, 60));
    }
    if (window.pet && window.pet.closeLobbyInput) window.pet.closeLobbyInput();
  } else {
    const code = v.toUpperCase();
    if (code && window.pet && window.pet.setLobbyCode) {
      window.pet.log('lobby-input code -> ' + code);
      window.pet.setLobbyCode(code);
    }
  }
}

ok.addEventListener('click', submit);
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submit();
});
